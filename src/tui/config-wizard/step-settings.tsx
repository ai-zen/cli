import type { ReactNode } from "react";
import { WizardContext } from "./engine.js";
import { SettingsScreen } from "../screens/settings.js";
import { t } from "../../i18n/index.js";

export function renderSettingsStep(ctx: WizardContext): ReactNode {
  const { activeStep, settings, settingChoiceLists, setSetting, error, go, cols, rows } = ctx;
  if (activeStep.kind !== "settings") return null;
  if (settings === null) {
    return (
      <SettingsScreen
        columns={cols}
        rows={rows}
        settings={[]}
        notice={t("settings.loading")}
        onSet={async () => null}
        onBack={() => go({ kind: "menu" })}
      />
    );
  }
  return (
    <SettingsScreen
      columns={cols}
      rows={rows}
      settings={settings}
      choiceLists={settingChoiceLists ?? undefined}
      notice={error ?? undefined}
      onSet={setSetting}
      onBack={() => go({ kind: "menu" })}
    />
  );
}
