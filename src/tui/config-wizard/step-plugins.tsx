import type { ReactNode } from "react";
import { WizardContext } from "./engine.js";
import { PluginsScreen } from "../screens/plugins.js";
import { t } from "../../i18n/index.js";

export function renderPluginsStep(ctx: WizardContext): ReactNode {
  const { activeStep, plugins, pluginsNotice, setPluginEnabled, cols, rows, go } = ctx;
  if (activeStep.kind !== "plugins") return null;
  if (plugins === null) {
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
