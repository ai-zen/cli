/**
 * 设置那一屏挂进配置向导的那一步（`wizard.tsx` 按 `kind` 挑的那一批之一）。
 *
 * 这一份只做两件「向导那一层有、设置那一屏没有」的事：**进来之前读一次那张登记表**
 * （`settings.get`；那一屏自己不收过程）与**退出去就回菜单**。其余全交给 `SettingsScreen` —— 它才是
 * 「行从登记表长出来」的那一屏（一个格名都不在那一份文件里）。
 *
 * **读不在这一份里发**（不在渲染里读、也不 `useEffect`）：这一批 step 都是纯函数（没有 hook），
 * 在这儿挂一个 hook 会撞「两次渲染之间 hook 个数不一样」那一条 —— 第一次进设置那一屏时它就在那儿。
 * 读在 `step-menu.tsx` 里 `go({ kind: "settings" })` 那一处发（进那一屏之前那一下），回来之后那张
 * 表已经在了。
 */
import type { ReactNode } from "react";
import { WizardContext } from "./engine.js";
import { SettingsScreen } from "../screens/settings.js";
import { t } from "../../i18n/index.js";

export function renderSettingsStep(ctx: WizardContext): ReactNode {
  const { activeStep, settings, settingChoiceLists, setSetting, error, go, cols, rows } = ctx;
  if (activeStep.kind !== "settings") return null;
  if (settings === null) {
    // 那一张表还没读到（进屏那一下没成）：照一句说清，不让用户对着一个空屏猜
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
