import type { ReactNode } from "react";
import { useWindowSize } from "ink";
import { useWizardEngine, type WizardContext } from "./engine.js";
import type { ConfigWizardProps, WizardStep } from "./types.js";
import { renderMenuStep } from "./step-menu.js";
import { renderEndpointsStep } from "./step-endpoints.js";
import { renderModelsStep } from "./step-models.js";
import { renderMcpStep } from "./step-mcp.js";
import { renderAgentsStep } from "./step-agents.js";
import { renderSimpleStep } from "./step-simple.js";
import { renderSettingsStep } from "./step-settings.js";
import { renderPluginsStep } from "./step-plugins.js";
import { renderNewEndpointStep } from "./step-new-endpoint.js";
import { renderOnboardingStep } from "./step-onboarding.js";
import { DEFAULT_TERMINAL_COLUMNS, DEFAULT_TERMINAL_ROWS } from "../layout-constants.js";

type StepRenderer = (ctx: WizardContext) => ReactNode;

const STEP_RENDERERS: Record<WizardStep["kind"], StepRenderer> = {
  onboarding: renderOnboardingStep,
  "onboarding-key": renderOnboardingStep,
  menu: renderMenuStep,
  settings: renderSettingsStep,
  plugins: renderPluginsStep,
  endpoints: renderEndpointsStep,
  endpoint: renderEndpointsStep,
  models: renderModelsStep,
  "models-of-endpoint": renderModelsStep,
  model: renderModelsStep,
  "image-models": renderModelsStep,
  "image-model": renderModelsStep,
  "new-model": renderModelsStep,
  "new-model-family": renderModelsStep,
  "new-image-model": renderModelsStep,
  mcp: renderMcpStep,
  "mcp-server": renderMcpStep,
  "mcp-new": renderMcpStep,
  "mcp-kv": renderMcpStep,
  agents: renderAgentsStep,
  agent: renderAgentsStep,
  "agent-perms": renderAgentsStep,
  "agent-model": renderAgentsStep,
  "agent-text": renderAgentsStep,
  "agent-new": renderAgentsStep,
  "new-endpoint": renderNewEndpointStep,
  edit: renderSimpleStep,
};

export function ConfigWizard(props: ConfigWizardProps) {
  const windowSize = useWindowSize();
  const cols = windowSize.columns ?? DEFAULT_TERMINAL_COLUMNS;
  const rows = windowSize.rows ?? DEFAULT_TERMINAL_ROWS;

  const engine = useWizardEngine(props);
  const ctx: WizardContext = { ...engine, cols, rows, props };

  return STEP_RENDERERS[engine.activeStep.kind](ctx);
}
