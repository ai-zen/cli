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
  agent_model_id: string | undefined,
): CredentialGap | null {
  if (config.models.length === 0) return "no-model";
  const model_id = textOf(agent_model_id) ?? textOf(config.default_model);
  if (model_id === undefined) return "no-model-chosen";
  const credential = resolveCredential(config, model_id);
  if (credential === undefined) return null;
  return credential.configured ? null : "no-key";
}

function textOf(value: string | null | undefined): string | undefined {
  return value === null || value === undefined || value === "" ? undefined : value;
}

function OnboardingGate(props: {
  host: HostHandles;
  workspace_id: string;
  config: AppConfig;
  agents: AgentDefinition[];
  servers: McpEntry[];
}) {
  const { exit } = useApp();
  return (
    <ConfigWizard
      host={{ client: props.host.client, modules: props.host.modules }}
      workspace_id={props.workspace_id}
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
  { kind: "ready" } | { kind: "cancelled" } | { kind: "onboarded"; model_id?: string };

interface BootCredentialInput {
  readonly host: HostHandles;
  readonly workspace_id: string;
  readonly agent_id?: string;
  readonly mount: (node: ReactElement) => Promise<unknown>;
}

export async function ensureBootCredential(input: BootCredentialInput): Promise<BootCredential> {
  const { host, workspace_id, agent_id, mount } = input;
  const [{ agents: definitions }, parsed] = await Promise.all([
    host.client.agents.list.query(),
    readSettingsConfig(host.client),
  ]);
  const agents = definitions.map(toDefinition);
  const agent = agent_id === undefined ? undefined : agents.find((item) => item.id === agent_id);
  if (missingCredential(parsed, agent?.model_id) === null) return { kind: "ready" };

  const servers = host.modules.includes("mcp")
    ? (await host.client.mcp.servers.list.query({ workspace_id })).servers
    : [];

  const result = (await mount(
    <OnboardingGate
      host={host}
      workspace_id={workspace_id}
      config={parsed}
      agents={agents}
      servers={servers}
    />,
  )) as WizardCloseResult | undefined;

  if (!result?.dirty) return { kind: "cancelled" };

  const after = await readSettingsConfig(host.client);
  const model_id = result.onboarded_model_id ?? after.default_model ?? undefined;
  return model_id === undefined ? { kind: "onboarded" } : { kind: "onboarded", model_id };
}
