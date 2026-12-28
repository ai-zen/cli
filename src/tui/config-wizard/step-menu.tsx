import { ReactNode } from "react";
import { WizardContext } from "./engine.js";
import { MenuStep } from "./menu.js";

export function renderMenuStep(ctx: WizardContext): ReactNode {
  const { config, agents, servers, notice, activeStep, snapshot, go, cols, rows, close, props } =
    ctx;
  const mcpUsable = props.host.modules.includes("mcp") && props.workspace_id !== "";
  if (activeStep.kind === "menu") {
    return (
      <MenuStep
        columns={cols}
        rows={rows}
        config={config}
        agents={agents}
        servers={servers}
        mcpUsable={mcpUsable}
        savedCount={snapshot().summary.length}
        notice={notice}
        onClose={close}
        onPick={(action) => {
          if (action === "endpoints") go({ kind: "endpoints" });
          else if (action === "models") go({ kind: "models" });
          else if (action === "image_models") go({ kind: "image-models" });
          else if (action === "mcp") go({ kind: "mcp", scope: "user" });
          else if (action === "agents") go({ kind: "agents" });
          else if (action === "settings") {
            void ctx.readSettings().then(() => go({ kind: "settings" }));
          } else if (action === "plugins") {
            void ctx.readPlugins().then(() => go({ kind: "plugins" }));
          } else close();
        }}
      />
    );
  }

  return null;
}
