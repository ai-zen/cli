import { useRef, useState } from "react";
import type { AppConfig, McpEntry } from "../../config.js";
import { agentListOf, type AgentList } from "../../agents-store.js";
import { resolveCredential } from "../../config-editor.js";
import { readConfig as readSettingsConfig } from "../../settings.js";
import { failureText } from "../../failure.js";
import type { WizardClient, WizardCloseResult, WizardStep } from "../config-wizard/index.js";
import { t } from "../../i18n/index.js";
import type { Notice } from "./notice.js";

interface WizardHostDeps {
  client: WizardClient;
  modules: readonly string[];
  model_id: string;
  workspace_id: string;
  notify: (text: string, tone?: Notice["tone"]) => void;
  hasSession: () => boolean;
  restart: () => void;
  reloadSession: () => void;
}

interface WizardHostState {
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
  client,
  modules,
  model_id,
  workspace_id,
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
    const { agents } = await client.agents.list.query();
    const servers =
      modules.includes("mcp") && workspace_id !== ""
        ? (await client.mcp.servers.list.query({ workspace_id })).servers
        : [];
    const parsed = await readSettingsConfig(client);
    return { config: parsed, agents: agentListOf(agents, parsed), servers };
  };

  const countSessionsByAgent = async (): Promise<Record<string, number> | null> => {
    try {
      const { workspaces } = await client.workspace.list.query();
      const perWorkspace = await Promise.all(
        workspaces.map((workspace) => client.session.list.query({ workspace_id: workspace.id })),
      );
      const counts: Record<string, number> = {};
      for (const session of perWorkspace.flatMap((listed) => listed.sessions)) {
        counts[session.agent_id] = (counts[session.agent_id] ?? 0) + 1;
      }
      return counts;
    } catch (error) {
      notify(t("chat.sessionCountFailed", { error: failureText(error) }), "error");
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
      const credential = resolveCredential(snapshots.config, model_id);
      if (!credential) {
        notify(t("chat.modelNoEndpoint", { id: model_id }), "error");
        return null;
      }
      return await takeover(
        { kind: "edit", field: "api_key", endpoint_id: credential.endpoint_id },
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
