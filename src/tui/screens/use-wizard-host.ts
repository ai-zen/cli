import { useRef, useState } from "react";
import type { AppConfig, McpEntry } from "../../config.js";
import { parseAppConfig } from "../../config.js";
import { agentListOf, type AgentList } from "../../agents-store.js";
import { resolveCredential } from "../../config-editor.js";
import { failureText } from "../../failure.js";
import type { WizardApi, WizardCloseResult, WizardStep } from "../config-wizard/index.js";
import { listMcpServers } from "../config-wizard/mcp-calls.js";
import { t } from "../../i18n/index.js";
import type { Notice } from "./notice.js";

export interface WizardHostDeps {
  api: WizardApi;
  modelId: string;
  workspaceId: string;
  notify: (text: string, tone?: Notice["tone"]) => void;
  hasSession: () => boolean;
  restart: () => void;
  reloadSession: () => void;
}

export interface WizardHostState {
  wizardStep: WizardStep | null;
  wizardConfig: AppConfig | null;
  wizardAgents: AgentList | null;
  wizardServers: McpEntry[] | null;
  wizardSessionsByAgent: Record<string, number> | null;
  openWizard: (step: WizardStep) => Promise<WizardCloseResult | null>;
  openKeyEditor: () => Promise<WizardCloseResult | null>;
  closeWizard: (result: WizardCloseResult) => void;
}

export function useWizardHost({
  api,
  modelId,
  workspaceId,
  notify,
  hasSession,
  restart,
  reloadSession,
}: WizardHostDeps): WizardHostState {
  const [wizardStep, setWizardStep] = useState<WizardStep | null>(null);
  const [wizardConfig, setWizardConfig] = useState<AppConfig | null>(null);
  const [wizardAgents, setWizardAgents] = useState<AgentList | null>(null);
  const [wizardServers, setWizardServers] = useState<McpEntry[] | null>(null);
  const [wizardSessionsByAgent, setWizardSessionsByAgent] = useState<Record<string, number> | null>(
    null,
  );
  const wizardResolver = useRef<((result: WizardCloseResult | null) => void) | null>(null);

  const settleWizard = (result: WizardCloseResult | null) => {
    const resolve = wizardResolver.current;
    wizardResolver.current = null;
    resolve?.(result);
  };

  const readSnapshots = async () => {
    // `config.get` 的出参在过程表上是 `{ config: Record<string, unknown> }`（形状由宿主那一侧声明）：
    // 读成客户端那一份 `AppConfig` 只走一个口（`parseAppConfig`），不在这里再逐格拼一遍
    const { config } = await api["config.get"].query();
    const definitions = await api["config.agents.list"].query();
    const servers = workspaceId === "" ? [] : await listMcpServers(api, workspaceId);
    const parsed = parseAppConfig(config);
    return { config: parsed, agents: agentListOf(definitions, parsed), servers };
  };

  const countSessionsByAgent = async (): Promise<Record<string, number> | null> => {
    try {
      const workspaces = await api["workspace.list"].query();
      const perWorkspace = await Promise.all(
        workspaces.map((workspace) => api["session.list"].query({ workspaceId: workspace.id })),
      );
      const counts: Record<string, number> = {};
      // `session.list` 的出参是 `{ sessions }`（不是数组）：按会话数一段一段数
      for (const session of perWorkspace.flatMap((listed) => listed.sessions)) {
        counts[session.agentId] = (counts[session.agentId] ?? 0) + 1;
      }
      return counts;
    } catch {
      return null;
    }
  };

  const takeover = (
    step: WizardStep,
    snapshots: {
      config: AppConfig;
      agents: AgentList;
      servers: McpEntry[];
    },
    sessionsByAgent: Record<string, number> | null = null,
  ): Promise<WizardCloseResult | null> => {
    setWizardConfig(snapshots.config);
    setWizardAgents(snapshots.agents);
    setWizardServers(snapshots.servers);
    setWizardSessionsByAgent(sessionsByAgent);
    settleWizard(null);
    const closed = new Promise<WizardCloseResult | null>((resolve) => {
      wizardResolver.current = resolve;
    });
    setWizardStep(step);
    return closed;
  };

  const openWizard = async (step: WizardStep): Promise<WizardCloseResult | null> => {
    try {
      const [snapshots, sessionsByAgent] = await Promise.all([
        readSnapshots(),
        countSessionsByAgent(),
      ]);
      return await takeover(step, snapshots, sessionsByAgent);
    } catch (error) {
      notify(t("chat.configReadFailed", { error: failureText(error) }), "error");
      return null;
    }
  };

  const openKeyEditor = async (): Promise<WizardCloseResult | null> => {
    try {
      const snapshots = await readSnapshots();
      const credential = resolveCredential(snapshots.config, modelId);
      if (!credential) {
        notify(t("chat.modelNoEndpoint", { id: modelId }), "error");
        return null;
      }
      return await takeover(
        { kind: "edit", field: "apiKey", endpointId: credential.endpointId },
        snapshots,
      );
    } catch (error) {
      notify(t("chat.configReadFailed", { error: failureText(error) }), "error");
      return null;
    }
  };

  const closeWizard = (result: WizardCloseResult) => {
    setWizardStep(null);
    setWizardConfig(null);
    setWizardAgents(null);
    setWizardServers(null);
    setWizardSessionsByAgent(null);
    settleWizard(result);
    const { summary } = result;
    if (summary.length === 1) {
      notify(t("chat.configUpdated", { line: summary[0]! }));
    } else if (summary.length > 1) {
      notify(
        t("chat.configUpdatedMulti", { lines: summary.map((line) => `  ${line}`).join("\n") }),
      );
    }
    if (!result.dirty) return;

    if (!hasSession()) {
      restart();
      return;
    }
    reloadSession();
  };

  return {
    wizardStep,
    wizardConfig,
    wizardAgents,
    wizardServers,
    wizardSessionsByAgent,
    openWizard,
    openKeyEditor,
    closeWizard,
  };
}
