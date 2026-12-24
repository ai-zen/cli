import { useApp } from "ink";
import type { ReactElement } from "react";
import { toDefinition } from "../agents-store.js";
import type { AgentDefinition, AppConfig, McpEntry } from "../config.js";
import { resolveCredential } from "../config-editor.js";
import { readConfig as readSettingsConfig } from "../settings.js";
import type { HostHandles } from "../server-client/index.js";
import { ConfigWizard, type WizardCloseResult } from "./config-wizard/index.js";

type CredentialGap = "no-model" | "no-model-chosen" | "no-key";

export function missingCredential(
  config: AppConfig,
  agentModelId: string | undefined,
): CredentialGap | null {
  if (config.models.length === 0) return "no-model";
  const modelId = textOf(agentModelId) ?? textOf(config.defaultModel);
  if (modelId === undefined) return "no-model-chosen";
  const credential = resolveCredential(config, modelId);
  if (credential === undefined) return null;
  return credential.configured ? null : "no-key";
}

function textOf(value: string | null | undefined): string | undefined {
  return value === null || value === undefined || value === "" ? undefined : value;
}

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
      host={{ client: props.host.client, modules: props.host.modules }}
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

export type BootCredential =
  { kind: "ready" } | { kind: "cancelled" } | { kind: "onboarded"; modelId?: string };

interface BootCredentialInput {
  readonly host: HostHandles;
  readonly workspaceId: string;
  readonly agentId?: string;
  readonly mount: (node: ReactElement) => Promise<unknown>;
}

export async function ensureBootCredential(input: BootCredentialInput): Promise<BootCredential> {
  const { host, workspaceId, agentId, mount } = input;
  const [{ agents: definitions }, parsed] = await Promise.all([
    host.client.agents.list.query(),
    readSettingsConfig(host.client),
  ]);
  const agents = definitions.map(toDefinition);
  const agent = agentId === undefined ? undefined : agents.find((item) => item.id === agentId);
  if (missingCredential(parsed, agent?.modelId) === null) return { kind: "ready" };

  const servers = host.modules.includes("mcp")
    ? (await host.client.mcp.servers.list.query({ workspaceId })).servers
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

  const after = await readSettingsConfig(host.client);
  const modelId = result.onboardedModelId ?? after.defaultModel ?? undefined;
  return modelId === undefined ? { kind: "onboarded" } : { kind: "onboarded", modelId };
}
