import type { AgentNS } from "@ai-zen/agents-core";

import { agentListOf, findAgent } from "../agents-store.js";
import { failureText } from "../failure.js";
import { t } from "../i18n/index.js";
import type { HostHandles } from "../server-client/index.js";
import { readConfig as readSettingsConfig } from "../settings.js";

export interface ChatTarget {
  agent_id?: string;
  workspace_id: string;
  messages?: readonly AgentNS.Message[];
  session_id?: string;
  resume?: boolean;
}

export interface TargetPlan {
  readonly target: ChatTarget;
  readonly bootError?: string;
}

// 助手目录为空、解析失败、设置缺格：都不拦进界面，交回一句提示接着往下走
export async function planTarget(input: {
  host: HostHandles;
  workspace_id: string;
  resume: boolean;
}): Promise<TargetPlan> {
  const empty: ChatTarget = { workspace_id: input.workspace_id };
  let config: Awaited<ReturnType<typeof readSettingsConfig>>;
  let agents: readonly unknown[];
  try {
    const [read, listed] = await Promise.all([
      readSettingsConfig(input.host.client),
      input.host.client.agents.list.query(),
    ]);
    config = read;
    agents = Array.isArray(listed?.agents) ? listed.agents : [];
  } catch (error) {
    return { target: empty, bootError: failureText(error) };
  }
  const list = agentListOf(agents, config);
  const agent = findAgent(list, list.default_agent_id ?? undefined);
  if (agent === undefined) {
    return {
      target: empty,
      bootError: list.agents.length === 0 ? t("app.noAgents") : t("app.noDefaultAgent"),
    };
  }
  return {
    target: {
      agent_id: agent.id,
      workspace_id: input.workspace_id,
      ...(input.resume ? { resume: true } : {}),
    },
  };
}
