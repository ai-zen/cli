import { ReactNode } from "react";
import { WizardContext } from "./engine.js";
import { MenuStep } from "./menu.js";

export function renderMenuStep(ctx: WizardContext): ReactNode {
  const { config, agents, servers, notice, activeStep, snapshot, go, cols, rows, close, props } =
    ctx;
  // MCP 那一项要两件事同时成立，缺一件就不露：
  // - 宿主装了 mcp 那一颗（`host.initialize` 的快照，TRD §10）：没装就答 `procedure-missing`；
  // - 这一段有项目（`workspaceId` 非空）：那三条过程都要项目 id（宿主按它换成目录），
  //   没有项目时问不了，而清单里那一句「用户 0 · 工作区 0」就成了替宿主说的话。
  // 同一对判据在 `screens/use-wizard-host.ts` 的读快照那一处也用一次：两处不能一处理一处不处理。
  const mcpUsable = props.host.modules.includes("mcp") && props.workspaceId !== "";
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
          else if (action === "imageModels") go({ kind: "image-models" });
          else if (action === "mcp") go({ kind: "mcp", scope: "user" });
          else if (action === "agents") go({ kind: "agents" });
          else if (action === "settings") {
            // 读那一张登记表排在进屏之前：设置那一屏自己是纯的（它不收过程，也不在渲染里发请求）
            void ctx.readSettings().then(() => go({ kind: "settings" }));
          } else if (action === "plugins") {
            // 同一条手法：插件那一份表也在进屏之前读一次（屏自己是纯的）
            void ctx.readPlugins().then(() => go({ kind: "plugins" }));
          } else close();
        }}
      />
    );
  }

  return null;
}
