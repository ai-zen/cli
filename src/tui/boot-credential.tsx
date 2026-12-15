/**
 * 开会话之前那一件「还没配好」：判据，以及配好之前摆的那一屏。
 *
 * 为什么判据要排在 `sessions.open` 之前：模型是装配期解析的（`models/resolveModel.ts` 的三级 ——
 * 会话行 > 助手定义 > 全局默认 —— 全落空就抛），于是空数据根首启那一下开会话必抛。判据要是排在
 * open 之后，就永远轮不到它，界面上只剩宿主那一句被当成 `bootError` 的红字，而那一句说的是
 * 「起不来」，不是「还没配」。
 *
 * 判据只认三种「还没配」（{@link missingCredential}）：配置里一条模型都没有、有模型而没有一台被
 * 选中、选中的那一台用的端点没有密钥。指不到模型的情形（那台模型不在配置里、或者它指的端点不在
 * 配置里）不算「没配好」—— 那是「这一条模型用不了」，宿主在建会话时会自己说，这里放行。
 *
 * **只有 open 之前这一判，没有 open 之后的第二判。** 续接那一段的行上写着哪个模型 id，客户端在
 * 开会话之前不知道（行是 `session.open` 才交回来的）；那一台要是没密钥，进去之后第一次投递会收到
 * 宿主那句「这个端点没有密钥」—— 那句话是真的、也是清楚的，不是静默。为了接住它再在 open 之后
 * 摆一次同一屏，代价是同一次启动可能连摆两回向导，换不来多少。
 *
 * 从不：替用户挑模型（那一格由向导里那一下确认写进配置，或者由宿主在第一次写密钥时顺手落下）、
 * 把读配置的失败折成「还没配」（读不出来是真失败，原样交给调用方）。
 */
import { useApp } from "ink";
import type { ReactElement } from "react";
import { toDefinition } from "../agents-store.js";
import type { AgentDefinition, AppConfig, McpEntry } from "../config.js";
import { parseAppConfig } from "../config.js";
import { resolveCredential } from "../config-editor.js";
import type { HostHandles } from "../server-client/index.js";
import { ConfigWizard, type WizardCloseResult } from "./config-wizard/index.js";

/** 「还没配好」的三种来路。整屏那一句不问是哪一种，分这三档是为了让判据读得出来 */
export type CredentialGap = "no-model" | "no-model-chosen" | "no-key";

/**
 * 这一台此刻还缺什么（`null` 是配好了，可以去开会话）。
 *
 * `agentModelId` 是这一段跑的那条助手定义绑的模型（`config.defaultAgent` 那一条）。三级解析的
 * 第一级（会话行上那一格）此刻还不存在 —— 会话正是在这一趟之后才开的。
 *
 * 空串当没写：那一格是自由读的，宿主那一侧 `findModel` 也把空串当「没有模型 id」。
 */
export function missingCredential(
  config: AppConfig,
  agentModelId: string | undefined,
): CredentialGap | null {
  // 这一档真宿主也造得出来：`config.json` 的 `models` 那一格写坏（不是数组）时，托管同步不碰它
  // （`normalize.ts` 的 `syncedModels`），宿主的配置读出来是空表（`Config.reload` 同一判据）——
  // 首启落到这里时那一屏得有一条能走的动作，见 `config-wizard/step-onboarding.tsx`
  if (config.models.length === 0) return "no-model";
  const modelId = textOf(agentModelId) ?? textOf(config.defaultModel);
  if (modelId === undefined) return "no-model-chosen";
  const credential = resolveCredential(config, modelId);
  // 认不出这一条模型（模型不在配置里、它指的端点不在配置里）：不是「没有密钥」，放行给宿主
  if (credential === undefined) return null;
  // 这里只看「这一条模型有没有密钥」，不问「它是不是首选」：端点没标首要模型时向导会记一句
  // `wiz.onboard.noPrimary` 并只存密钥、不动默认项 —— 那之后仍是这一档，刻意不拦：出厂的四个端点
  // 都有首要模型，首启走不到那里；落到那一档的人手里已经是自建端点，`/model` 与 `/config` 是他的
  // 去处，不在首启屏上替他多摆一步
  return credential.configured ? null : "no-key";
}

/** 那一格写没写：空串与 `undefined` 同一条路（见 {@link missingCredential}） */
function textOf(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : value;
}

/**
 * 上手那一屏：向导从 `onboarding` 那一档起（选服务商 → 填密钥 → 定首要模型），保存即关
 * （`closeOnSave`），Esc 放弃。占满终端，所以挂法与主屏同一处（调用方交进来的 `mount`）。
 */
function OnboardingGate(props: {
  host: HostHandles;
  workspaceId: string;
  config: AppConfig;
  agents: AgentDefinition[];
  servers: McpEntry[];
}) {
  const { exit } = useApp();
  return (
    <ConfigWizard
      host={{ api: props.host.api, modules: props.host.modules }}
      workspaceId={props.workspaceId}
      config={props.config}
      agents={props.agents}
      servers={props.servers}
      onboarding
      closeOnSave
      initialStep={{ kind: "onboarding" }}
      onClose={(result) => exit(result)}
    />
  );
}

/** 这一趟的结果：`ready` 是本来就不缺，`onboarded` 是向导里配完了，`cancelled` 是向导里放弃了 */
export type BootCredential =
  { kind: "ready" } | { kind: "cancelled" } | { kind: "onboarded"; modelId?: string };

export interface BootCredentialInput {
  readonly host: HostHandles;
  readonly workspaceId: string;
  /** 这一段跑哪条助手定义：判据要看它绑的那台模型 */
  readonly agentId?: string;
  /** 挂一屏、等它退（`tui/index.tsx` 的 `mount`）：向导要占满终端 */
  readonly mount: (node: ReactElement) => Promise<unknown>;
}

/**
 * 开会话之前走这一趟：缺模型或者缺密钥就摆上手那一屏，配完才回来。
 *
 * 回 `cancelled` 是用户在向导里放弃了 —— 那不是失败，但没有改动，进界面也只会在第一次投递时
 * 收到宿主那一句「这个端点没有密钥」。
 *
 * 配完之后重读一次配置：向导写的是宿主那份，客户端手里这一份已经是向导开始那一刻读的了；这一台
 * 新会话跑哪台模型从那一份里认（向导那几个动作给的那一台优先）。
 */
export async function ensureBootCredential(input: BootCredentialInput): Promise<BootCredential> {
  const { host, workspaceId, agentId, mount } = input;
  const [{ config }, definitions] = await Promise.all([
    host.api["config.get"].query(),
    host.api["config.agents.list"].query(),
  ]);
  const agents = definitions.map(toDefinition);
  const agent = agentId === undefined ? undefined : agents.find((item) => item.id === agentId);
  const parsed = parseAppConfig(config);
  if (missingCredential(parsed, agent?.modelId) === null) return { kind: "ready" };

  // 宿主没装 mcp 那一颗时不去问那三条（会拿到 `procedure-missing`）：判据与向导菜单里那一格同一条
  const servers = host.modules.includes("mcp")
    ? (await host.api["config.mcp.list"].query({ workspaceId })).servers
    : [];

  const result = (await mount(
    <OnboardingGate
      host={host}
      workspaceId={workspaceId}
      config={parsed}
      agents={agents}
      servers={servers}
    />,
  )) as WizardCloseResult | undefined;

  if (!result?.dirty) return { kind: "cancelled" };

  const { config: after } = await host.api["config.get"].query();
  const modelId = result.onboardedModelId ?? parseAppConfig(after).defaultModel;
  return modelId === undefined ? { kind: "onboarded" } : { kind: "onboarded", modelId };
}
