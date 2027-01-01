import type { SessionView } from "@ai-zen/agents-sdk";

import { checkAgentSwitch, listAgentChoices } from "../agent-switch.js";
import { agentListOf, toDefinition } from "../agents-store.js";
import type { AgentDefinition, AppConfig, ModelDefinition } from "../config.js";
import { resolveCredential } from "../config-editor.js";
import { failureText } from "../failure.js";
import { SUPPORTED_LOCALES, getLocale, normalizeLocale, t } from "../i18n/index.js";
import {
  isThemePreference,
  persistLocale,
  persistTheme,
  type ThemePreference,
} from "../i18n/preferences.js";
import {
  agentThinkingOf,
  effortLabel,
  effortLabelText,
  isAdjustable,
  modelParamsWithLevel,
  thinkingView,
} from "../reasoning-effort.js";
import type { ChatSession } from "../session.js";
import { readConfig } from "../settings.js";
import { applyThemePreference, currentThemePreference } from "../tui/theme.js";
import type { NoticeTone, ThinkingState } from "../types/index.js";
import { rowOf, type ChatCommandHost, type CommandHandler } from "./context.js";
import type { CommandName } from "./registry.js";
import type { CommandClient, SelectItem } from "./types.js";

const cmdBrief: CommandHandler = async ({ toggleViewMode, push, client }) => {
  const next = toggleViewMode();
  const mode = next === "brief" ? t("cmd.brief.brief") : t("cmd.brief.detailed");
  try {
    await client.settings.set.mutate({ key: "view_mode", value: next });
  } catch (error: unknown) {
    push(t("cmd.brief.saveFailed", { mode, error: failureText(error) }), "error");
    return;
  }
  push(mode);
};

type ModelScope = "session" | "agent" | "global";

type ModelTarget = ModelScope | "matching";

interface ModelSelection {
  scope: ModelTarget;
  model_id: string | undefined;
}

const MODEL_SCOPE_FLAGS: Record<string, ModelTarget> = {
  a: "agent",
  g: "global",
  r: "matching",
};

// endpoint_id 缺了照宿主折成空串：不折的话这些模型各落一个 undefined 键，分组成谁也对不上的散条目
function endpointIdOf(model: ModelDefinition): string {
  return model.endpoint_id ?? "";
}

function parseModelSelection(args: readonly string[]): ModelSelection {
  const flag = args[0]?.toLowerCase();
  const scope = flag ? MODEL_SCOPE_FLAGS[flag] : undefined;
  if (!scope) return { scope: "session", model_id: args[0] };
  return { scope, model_id: args[1] };
}

async function modelSourceOf(client: CommandClient, session: ChatSession): Promise<ModelScope> {
  const view = rowOf(session);
  const { agent } = await client.agents.get.query({ agent_id: view.agent_id });
  const definitionModelId = toDefinition(agent).model_id ?? null;
  if (session.model_id !== null) return "session";
  return definitionModelId !== null ? "agent" : "global";
}

async function pickModelId(
  config: AppConfig,
  session: ChatSession,
  scopeName: string,
  level: string,
  pick: ChatCommandHost["pick"],
): Promise<string | null> {
  const models = config.models;
  const current = models.find((model) => model.id === session.model_id);
  const byEndpoint = new Map<string, ModelDefinition[]>();
  for (const model of models) {
    const key = endpointIdOf(model);
    const bucket = byEndpoint.get(key);
    if (bucket === undefined) byEndpoint.set(key, [model]);
    else bucket.push(model);
  }
  const endpointIds = [
    ...config.endpoints.map((endpoint) => endpoint.id).filter((id) => byEndpoint.has(id)),
    ...[...byEndpoint.keys()].filter((id) => !config.endpoints.some((e) => e.id === id)),
  ];
  const endpointName = new Map(
    config.endpoints.map((endpoint) => [endpoint.id, endpoint.name ?? endpoint.id] as const),
  );

  const endpointItems: SelectItem<string>[] = endpointIds.map((id) => ({
    label:
      id === current?.endpoint_id
        ? `${endpointName.get(id) ?? id}${t("common.current")}`
        : (endpointName.get(id) ?? id),
    value: id,
    hint: t("cmd.model.endpointHint", { count: byEndpoint.get(id)?.length ?? 0 }),
  }));
  const pickedEndpoint = await pick(
    t("cmd.model.endpointTitle", { scope: scopeName, level }),
    endpointItems,
  );
  if (pickedEndpoint == null) return null;

  const items: SelectItem<string>[] = (byEndpoint.get(pickedEndpoint) ?? []).map((model) => {
    const label = model.name || model.id;
    return {
      label: model.id === session.model_id ? `${label}${t("common.current")}` : label,
      value: model.id,
      hint: model.id,
    };
  });
  const picked = await pick(
    t("cmd.model.title", {
      scope: scopeName,
      level,
      endpoint: endpointName.get(pickedEndpoint) ?? pickedEndpoint,
    }),
    items,
  );
  return picked;
}

async function ensureModelKey(
  config: AppConfig,
  target: ModelDefinition,
  push: (text: string, tone?: NoticeTone) => void,
  ensureKey: ChatCommandHost["ensureKey"],
): Promise<boolean> {
  const credential = resolveCredential(config, target.id);
  if (credential === undefined || credential.configured) return true;
  push(t("cmd.model.keyMissing", { endpoint: credential.endpointName }));
  const ready = await ensureKey(credential.endpoint_id);
  if (ready) return true;
  push(
    t("cmd.model.keyCancelled", {
      model: target.name || target.id,
      endpoint: credential.endpointName,
    }),
    "error",
  );
  return false;
}

async function currentModelOfScope(
  scope: ModelScope,
  session: ChatSession,
  config: AppConfig,
  client: CommandClient,
  view: SessionView,
): Promise<string | null | undefined> {
  if (scope === "session") return session.model_id;
  if (scope === "global") return config.default_model;
  const { agent } = await client.agents.get.query({ agent_id: view.agent_id });
  return toDefinition(agent).model_id;
}

interface ModelApplyContext {
  readonly session: ChatSession;
  readonly client: CommandClient;
  readonly config: AppConfig;
  readonly view: SessionView;
  readonly chosen: string;
  readonly target: ModelDefinition;
  readonly push: (text: string, tone?: NoticeTone) => void;
  readonly ensureKey: ChatCommandHost["ensureKey"];
}

async function applyModelMatching(ctx: ModelApplyContext): Promise<void> {
  const { session, client, config, view, chosen, target, push, ensureKey } = ctx;
  const targetName = target.name || target.id;
  const sourceModelId = view.model_id;
  if (chosen === sourceModelId) {
    push(t("cmd.model.allAlready", { name: targetName, id: chosen }));
    return;
  }
  const { sessions } = await client.session.list.query({});
  const matches = sessions.filter((one) => one.model_id === sourceModelId);
  if (!(await ensureModelKey(config, target, push, ensureKey))) return;
  let updated = 0;
  let skipped = 0;
  for (const one of matches) {
    if (one.alive && one.state !== "idle") {
      skipped += 1;
      continue;
    }
    if (one.id === session.session_id) await session.setModel({ model_id: chosen });
    else await client.session.setModel.mutate({ session_id: one.id, model_id: chosen });
    updated += 1;
  }
  push(
    skipped > 0
      ? t("cmd.model.replacedSkipped", { n: updated, skipped, name: targetName, id: chosen })
      : t("cmd.model.replaced", { n: updated, name: targetName, id: chosen }),
  );
}

async function applyModelToScope(
  ctx: ModelApplyContext,
  scope: ModelScope,
  scopeName: string,
): Promise<void> {
  const { session, client, config, view, chosen, target, push, ensureKey } = ctx;
  const targetName = target.name || target.id;
  if (chosen === (await currentModelOfScope(scope, session, config, client, view))) {
    const alreadyScope =
      scope === "session"
        ? t(`cmd.model.scope.${await modelSourceOf(client, session)}`)
        : scopeName;
    push(t("cmd.model.already", { scope: alreadyScope, id: chosen }));
    return;
  }
  if (!(await ensureModelKey(config, target, push, ensureKey))) return;
  if (scope === "session") {
    await session.setModel({ model_id: chosen });
    push(t("cmd.model.done", { scope: scopeName, name: targetName, id: chosen }));
    return;
  }
  if (scope === "agent") {
    await client.agents.update.mutate({
      agent_id: view.agent_id,
      change: { model_id: chosen },
    });
    push(
      t("modelSwitch.summary", {
        name: targetName,
        id: chosen,
        agent: view.agent_id,
        hint: t("modelSwitch.resetHint"),
      }),
    );
    return;
  }
  await client.settings.set.mutate({ key: "default_model", value: chosen });
  push(t("cmd.model.done", { scope: scopeName, name: targetName, id: chosen }));
}

const cmdModel: CommandHandler = async ({ session, client, push, args, pick, ensureKey }) => {
  const config = await readConfig(client);
  const models = config.models;
  if (models.length === 0) {
    push(t("cmd.model.noModels"), "error");
    return;
  }

  const view = rowOf(session);
  const selection = parseModelSelection(args);
  const scopeName = t(`cmd.model.scope.${selection.scope}`);
  let chosen = selection.model_id;
  if (chosen !== undefined && !models.some((model) => model.id === chosen)) {
    push(
      t("cmd.model.unknown", { id: chosen, options: models.map((model) => model.id).join(" / ") }),
      "error",
    );
    return;
  }
  if (chosen === undefined) {
    const level = t(`cmd.model.scope.${await modelSourceOf(client, session)}`);
    const picked = await pickModelId(config, session, scopeName, level, pick);
    if (picked === null) {
      push(t("cmd.model.cancelled"));
      return;
    }
    chosen = picked;
  }

  const target = models.find((model) => model.id === chosen)!;
  const ctx: ModelApplyContext = {
    session,
    client,
    config,
    view,
    chosen,
    target,
    push,
    ensureKey,
  };
  if (selection.scope === "matching") {
    await applyModelMatching(ctx);
    return;
  }
  await applyModelToScope(ctx, selection.scope, scopeName);
};

type ThinkScope = "session" | "agent";

const THINK_CLEAR = "__clear__";

function sessionThinkingOf(
  session: ChatSession,
  definition: AgentDefinition,
  config: AppConfig,
): ThinkingState {
  return agentThinkingOf(
    {
      ...definition,
      model_id: session.model_id ?? definition.model_id,
      model_params: modelParamsWithLevel(definition.model_params, session.reasoning_level),
    },
    config,
  );
}

interface ThinkTarget {
  readonly scope: ThinkScope;
  readonly view: SessionView;
  readonly definition: AgentDefinition;
  readonly thinking: ThinkingState;
  readonly modelLabel: string;
  readonly direct: string | undefined;
  readonly current: string | null;
  readonly cleared: boolean;
}

async function resolveThinkTarget(
  deps: { session: ChatSession; client: CommandClient },
  args: readonly string[],
): Promise<ThinkTarget> {
  const { session, client } = deps;
  const view = rowOf(session);
  const flag = args[0]?.toLowerCase();
  const scope: ThinkScope = flag === "a" ? "agent" : "session";
  const direct = scope === "agent" ? args[1] : args[0];

  const config = await readConfig(client);
  const definition = toDefinition(
    (await client.agents.get.query({ agent_id: view.agent_id })).agent,
  );
  const thinking =
    scope === "agent"
      ? agentThinkingOf(definition, config)
      : sessionThinkingOf(session, definition, config);
  const model_id = session.model_id ?? definition.model_id ?? config.default_model;
  const modelLabel = model_id ?? t("status.noModel");
  const current = thinking.source === "manual" ? thinking.selected : null;
  const cleared = scope === "session" ? current === null : thinking.source === "following_default";
  return { scope, view, definition, thinking, modelLabel, direct, current, cleared };
}

async function pickThinkLevel(
  target: ThinkTarget,
  pick: ChatCommandHost["pick"],
): Promise<string | null> {
  const items: SelectItem<string>[] = [
    {
      label: `${t("cmd.think.followDefault")}${target.cleared ? t("common.current") : ""}`,
      value: target.scope === "session" ? "default" : THINK_CLEAR,
      hint:
        target.scope === "session"
          ? t("cmd.think.clearHintSession")
          : t("cmd.think.clearHintAgent"),
    },
    ...target.thinking.levels.map((value) => ({
      label: `${effortLabel(value)}${value === target.current ? t("common.current") : ""}`,
      value,
      hint: value,
    })),
  ];
  const levelText = thinkingView(target.thinking).text;
  const title =
    target.scope === "agent"
      ? t("cmd.think.titleAgent", { level: levelText })
      : t("cmd.think.titleSession", { level: levelText });
  return await pick(title, items);
}

async function applyThink(
  target: ThinkTarget,
  answer: string,
  deps: {
    session: ChatSession;
    client: CommandClient;
    push: (text: string, tone?: NoticeTone) => void;
  },
): Promise<void> {
  const { session, client, push } = deps;
  const next = answer === "default" || answer === THINK_CLEAR ? null : answer;
  if (next === null ? target.cleared : target.current === next) {
    push(t("cmd.think.unchanged"));
    return;
  }
  if (target.scope === "session") {
    // null 有明确意思（跟随助手定义上那个档位），必须照发，不能省掉
    await session.setModel({ reasoning_level: next });
    push(t("effort.summarySession", { label: effortLabelText(next), model: target.modelLabel }));
    return;
  }
  await client.agents.update.mutate({
    agent_id: target.view.agent_id,
    change: { model_params: modelParamsWithLevel(target.definition.model_params, next) },
  });
  push(
    t("effort.summary", {
      label: effortLabelText(next),
      id: target.view.agent_id,
      model: target.modelLabel,
    }),
  );
}

const cmdThink: CommandHandler = async ({ session, client, push, args, pick }) => {
  const target = await resolveThinkTarget({ session, client }, args);
  if (!isAdjustable(target.thinking)) {
    push(t("cmd.think.notAdjustable", { id: target.modelLabel }), "error");
    return;
  }
  const unknownLevel =
    target.direct !== undefined &&
    !target.thinking.levels.includes(target.direct) &&
    !(target.scope === "session" && target.direct === "default");
  if (unknownLevel) {
    push(
      t("cmd.think.unknown", { level: target.direct, options: target.thinking.levels.join(" / ") }),
      "error",
    );
    return;
  }
  let answer = target.direct;
  if (answer === undefined) {
    const picked = await pickThinkLevel(target, pick);
    if (picked == null) {
      push(t("cmd.think.cancelled"));
      return;
    }
    answer = picked;
  }
  await applyThink(target, answer, { session, client, push });
};

const cmdAgent: CommandHandler = async ({ session, client, push, args, pick }) => {
  const config = await readConfig(client);
  const { agents } = await client.agents.list.query();
  const list = agentListOf(agents, config);
  const choices = listAgentChoices(config, list);
  if (choices.length === 0) {
    push(t("cmd.agent.noAgents"), "error");
    return;
  }

  let chosen = args[0];
  if (chosen !== undefined && !choices.some((choice) => choice.id === chosen)) {
    push(
      t("cmd.agent.unknown", {
        id: chosen,
        options: choices.map((choice) => choice.id).join(" / "),
      }),
      "error",
    );
    return;
  }
  if (chosen === undefined) {
    const items: SelectItem<string>[] = choices.map((choice) => ({
      label: `${choice.name}${choice.id === session.agent_id ? t("common.current") : ""}`,
      value: choice.id,
      hint: choice.model_name,
    }));
    const picked = await pick(t("cmd.agent.title"), items);
    if (picked == null) {
      push(t("cmd.agent.cancelled"));
      return;
    }
    chosen = picked;
  }

  const check = checkAgentSwitch({ config, list, target_agent_id: chosen });
  if (!check.ok) {
    push(
      t("cmd.agent.unavailableReason", { name: check.name, reason: check.reason ?? "" }),
      "error",
    );
    return;
  }

  await client.settings.set.mutate({ key: "default_agent", value: chosen });
  push(
    chosen === session.agent_id
      ? t("cmd.agent.alreadyOn", { summary: check.summary })
      : check.summary,
  );
};

const cmdLang: CommandHandler = async ({ push, args, refreshLocale, client, logger }) => {
  const wanted = args[0]?.toLowerCase();
  const picked = SUPPORTED_LOCALES.find((locale) => locale === wanted);
  if (wanted && !picked) {
    push(t("cmd.lang.unknown", { lang: wanted }), "error");
    return;
  }
  const target = picked ?? (getLocale() === "zh" ? "en" : "zh");
  const { setting } = await client.settings.set.mutate({ key: "language", value: target });
  const value: unknown = setting.value;
  const applied = normalizeLocale(typeof value === "string" ? value : target);
  if (!applied) {
    push(t("cmd.lang.unknown", { lang: String(value) }), "error");
    return;
  }
  await persistLocale(applied, logger);
  refreshLocale();
  push(t("notice.languageChanged"));
};

const THEME_CHOICES: readonly {
  value: ThemePreference;
  labelKey: string;
  hintKey: string;
}[] = [
  { value: "auto", labelKey: "cmd.theme.auto", hintKey: "cmd.theme.autoHint" },
  { value: "dark", labelKey: "cmd.theme.dark", hintKey: "cmd.theme.darkHint" },
  { value: "light", labelKey: "cmd.theme.light", hintKey: "cmd.theme.lightHint" },
];

const cmdTheme: CommandHandler = async ({ push, args, pick, refreshTheme, logger }) => {
  const typed = args[0]?.toLowerCase();
  let mode: ThemePreference;
  if (typed === undefined) {
    const picked = await pick(
      t("cmd.theme.title"),
      THEME_CHOICES.map((choice) => ({
        label: t(choice.labelKey),
        value: choice.value,
        hint: t(choice.hintKey),
      })),
      { initialValue: currentThemePreference() },
    );
    if (picked === null) {
      push(t("cmd.theme.cancelled"));
      return;
    }
    if (!isThemePreference(picked)) {
      push(t("cmd.theme.unknown", { value: String(picked) }), "error");
      return;
    }
    mode = picked;
  } else if (isThemePreference(typed)) {
    mode = typed;
  } else {
    push(t("cmd.theme.unknown", { value: typed }), "error");
    return;
  }
  applyThemePreference(mode);
  refreshTheme();
  await persistTheme(mode, logger);
  push(t("cmd.theme.done", { mode: t(`cmd.theme.${mode}`) }));
};

export const modelCommands = {
  model: cmdModel,
  think: cmdThink,
  agent: cmdAgent,
  brief: cmdBrief,
  lang: cmdLang,
  theme: cmdTheme,
} satisfies Partial<Record<CommandName, CommandHandler>>;
