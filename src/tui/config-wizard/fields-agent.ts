import type { AgentDefinition } from "../../config.js";
import {
  agentPromptText,
  findModel,
  formatAgentPermission,
  patchPermission,
  PERMISSION_DIMENSIONS,
  parsePermission,
  summarizePermissions,
} from "../../config-editor.js";
import {
  agentThinkingOf,
  isAdjustable,
  modelParamsWithLevel,
  thinkingView,
} from "../../reasoning-effort.js";
import { t } from "../../i18n/index.js";
import type { PermissionDimension } from "../../config-editor.js";
import type { DetailField } from "./detail.js";
import type { FieldContext } from "./fields-kit.js";
import type { AgentChange } from "./types.js";

const PERMISSION_DIMENSION_LABEL_KEY: Record<PermissionDimension, string> = {
  tools: "perm.tools",
  skills: "perm.skills",
  mcps: "perm.mcps",
};

function summarizeMultiline(text: string): string {
  const body = text.replace(/\r\n/g, "\n").trim();
  if (!body) return t("common.emptyWithEditor");
  const lines = body.split("\n");
  return lines.length > 1
    ? t("common.linesWithEditor", { n: lines.length })
    : t("common.bodyWithEditor", { text: body });
}

export function buildAgentFields(ctx: FieldContext, agent: AgentDefinition): DetailField[] {
  const kindName = "Agent";
  const save = (change: AgentChange, label: string) =>
    ctx.writers.updateAgent(
      agent.id,
      change,
      t("wiz.agentFieldUpdated", { kind: kindName, id: agent.id, label, suffix: "" }),
    );
  const thinking = agentThinkingOf(agent, ctx.config);
  const modelLabel = findModel(ctx.config, agent.model_id ?? ctx.config.default_model)?.name;
  const fields: DetailField[] = [
    ctx.nameField(agent.id, agent.name, (next, label) => save({ name: next }, label)),
    ctx.descriptionField(agent.description, (raw) =>
      save({ description: raw }, t("field.description")),
    ),
    {
      key: "model_id",
      label: t("field.model"),
      kind: "open",
      value: agent.model_id
        ? (modelLabel ?? agent.model_id)
        : ctx.config.default_model
          ? t("wiz.agents.followingDefault", {
              model:
                findModel(ctx.config, ctx.config.default_model)?.name ?? ctx.config.default_model,
            })
          : t("common.unset"),
      open: () => ctx.go({ kind: "agent-model", agent_id: agent.id }),
    },
  ];
  if (isAdjustable(thinking)) {
    fields.push({
      key: "thinking",
      label: t("field.thinking"),
      kind: "enum",
      value: thinkingView(thinking).text,
      options: thinking.levels.map((level) => ({ label: level, value: level })),
      commit: (raw) =>
        raw === thinking.selected
          ? null
          : ctx.writers.setAgentThinking(
              agent.id,
              {
                model_params: modelParamsWithLevel(agent.model_params, raw),
              },
              t("wiz.agentThinkingUpdated", { id: agent.id, level: raw }),
            ),
    });
  }
  for (const [key, label, pick] of [
    ["handoffTokens", "field.handoff_threshold", "handoff"],
    ["guardTokens", "field.guard_threshold", "guard"],
  ] as const) {
    const shown = agent.token_thresholds?.[pick];
    fields.push({
      key,
      label: t(label),
      kind: "number",
      value: shown === undefined ? t("common.unsetPlain") : String(shown),
      initial: shown === undefined ? "" : String(shown),
      commit: (raw) => {
        if (!raw.trim()) return null;
        const n = Math.floor(Number(raw.trim()));
        if (!Number.isFinite(n)) return t("err.positiveInteger");
        return save({ token_thresholds: { ...agent.token_thresholds, [pick]: n } }, t(label));
      },
    });
  }
  fields.push({
    key: "prompt",
    label: t("field.prompt"),
    kind: "open",
    value: summarizeMultiline(agentPromptText(agent.messages)),
    open: () => ctx.go({ kind: "agent-text", agent_id: agent.id, field: "prompt" }),
  });
  fields.push({
    key: "permissions",
    label: t("field.permissions"),
    kind: "open",
    value: summarizePermissions(agent.permissions),
    open: () => ctx.go({ kind: "agent-perms", agent_id: agent.id }),
  });
  return fields;
}

export function buildAgentPermFields(ctx: FieldContext, agent: AgentDefinition): DetailField[] {
  const kindName = "Agent";
  const confirm = { title: t("wiz.agentWrite.confirmTitle"), cost: [t("wiz.agentWrite.cost")] };
  return PERMISSION_DIMENSIONS.map((dim) => ({
    key: dim,
    label: t(PERMISSION_DIMENSION_LABEL_KEY[dim]),
    kind: "text" as const,
    value: formatAgentPermission(agent.permissions, dim) || t("common.permissionsDeniedAll"),
    initial: formatAgentPermission(agent.permissions, dim),
    confirm,
    commit: (raw: string) => {
      const parsed = parsePermission(raw);
      if (typeof parsed === "string") return parsed;
      return ctx.writers.updateAgent(
        agent.id,
        { permissions: patchPermission(agent.permissions, dim, parsed) },
        t("wiz.agentPermissionUpdated", { kind: kindName, id: agent.id, dim }),
      );
    },
  }));
}
