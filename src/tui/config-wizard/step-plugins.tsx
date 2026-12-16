/**
 * 插件那一屏挂进配置向导的那一步（与 `step-settings.tsx` 同一手法）。
 *
 * 这一份只做两件「向导那一层有、插件那一屏没有」的事：把引擎手里的那一份表（与它读失败时那一句）
 * 递给屏，与「退出去就回菜单」。读不在这一份里发（不发请求、不挂 hook）：进屏那一下由 `step-menu.tsx`
 * 的 `go({ kind: "plugins" })` 之前那一处发（`readPlugins`），屏画的是那一刻拿到的那一份。
 */
import type { ReactNode } from "react";
import { WizardContext } from "./engine.js";
import { PluginsScreen } from "../screens/plugins.js";
import { t } from "../../i18n/index.js";

export function renderPluginsStep(ctx: WizardContext): ReactNode {
  const { activeStep, plugins, pluginsNotice, setPluginEnabled, cols, rows, go } = ctx;
  if (activeStep.kind !== "plugins") return null;
  if (plugins === null) {
    // 那一份表还没读到（进屏那一下没成）：照那一句说清，不让人对着一个空屏猜
    return (
      <PluginsScreen
        columns={cols}
        rows={rows}
        plugins={[]}
        notice={pluginsNotice ?? t("plugins.loading")}
        onToggle={async () => null}
        onBack={() => go({ kind: "menu" })}
      />
    );
  }
  return (
    <PluginsScreen
      columns={cols}
      rows={rows}
      plugins={plugins.plugins}
      stateError={plugins.stateError ?? null}
      onToggle={setPluginEnabled}
      onBack={() => go({ kind: "menu" })}
    />
  );
}
