/**
 * 选项目那一屏：连的是**远端**那一台、而且从没在这台上记过「上次进的是哪个项目」时摆出来。
 *
 * 为什么只有远端：本机那一台用当前目录（`workspace.ensure` 认一个、拉一个就完了，见 `workspace.ts`），
 * 没得选；远端那一台上有什么项目这台机器上一概不知道，**不许拿本机的当前目录顶上** —— 那是这台机器
 * 上的路径，在它那台机器上多半压根不存在，替他挑了等于在别人的目录里说话。所以远端那一台只在记着
 * 的那一个与这里选的那一个之间走（PRD 4.5「第一次进某个目录，先让人选一个项目」）。
 *
 * 列表是宿主那一侧的项目清单（`workspace.list`），「新建」那一项要一个**宿主上的路径**（不是本机的：
 * 路径那一行字已经把这件事说在屏幕上）。宿主上一个项目都没有时直接进填路径那一屏 —— 摆一个只有
 * 「新建」一行的列表是让人多按一次 Enter。
 *
 * 从不做什么：不按本机的规则拼路径（原样递上去，归一化在宿主那一侧）、不把「读不到清单」当成
 * 「一个项目都没有」（那是两件事：一个是连不上，一个是真没有）。
 */
import { Box, Text, useApp, useInput, useWindowSize } from "ink";
import { useEffect, useRef, useState } from "react";

import { failureText } from "../../failure.js";
import { t } from "../../i18n/index.js";
import {
  listWorkspaces,
  useOrRegisterWorkspace,
  workspaceHint,
  type WorkspaceCaller,
  type WorkspaceSnapshot,
} from "../../workspace.js";
import { SelectList, Spinner, type SelectItem } from "../components.js";
import { PromptScreen } from "../config-wizard/index.js";
import { theme } from "../theme.js";

export type WorkspacePickResult =
  { kind: "chosen"; workspace: WorkspaceSnapshot } | { kind: "exit" };

const NEW_WORKSPACE = "__new__";

export interface WorkspacePickScreenProps {
  connection: WorkspaceCaller;
  /** 结局交到哪儿（不给就是 ink 的 `exit`）：用例要接得住它，不去动 ink 的退出通道 */
  onResult?: (result: WorkspacePickResult) => void;
  terminalSize?: { columns: number; rows: number };
}

type Phase = "loading" | "list" | "path" | "failed";

export function WorkspacePickScreen(props: WorkspacePickScreenProps) {
  const windowSize = useWindowSize();
  const columns = props.terminalSize?.columns ?? windowSize.columns ?? 80;
  const rows = props.terminalSize?.rows ?? windowSize.rows ?? 24;
  const { exit } = useApp();
  const finish = props.onResult ?? exit;

  const [phase, setPhase] = useState<Phase>("loading");
  const [workspaces, setWorkspaces] = useState<WorkspaceSnapshot[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pathError, setPathError] = useState<string | null>(null);

  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const listed = await listWorkspaces(props.connection);
        if (!alive.current) return;
        setWorkspaces(listed);
        setPhase(listed.length === 0 ? "path" : "list");
      } catch (error) {
        if (!alive.current) return;
        setLoadError(failureText(error));
        setPhase("failed");
      }
    })();
  }, [props.connection]);

  const submitPath = async (raw: string): Promise<void> => {
    const cwd = raw.trim();
    if (cwd === "") {
      setPathError(t("ws.pathEmpty"));
      return;
    }
    setPathError(null);
    try {
      const workspace = await useOrRegisterWorkspace(props.connection, cwd);
      if (!alive.current) return;
      finish({ kind: "chosen", workspace } satisfies WorkspacePickResult);
    } catch (error) {
      if (!alive.current) return;
      setPathError(failureText(error));
    }
  };

  useInput((input, key) => {
    if (key.ctrl && input === "c") finish({ kind: "exit" } satisfies WorkspacePickResult);
    else if (key.escape && phase !== "path") finish({ kind: "exit" } satisfies WorkspacePickResult);
  });

  if (phase === "loading") {
    return (
      <Box paddingX={1}>
        <Spinner label={t("ws.loading")} />
      </Box>
    );
  }

  if (phase === "failed") {
    return (
      <Box flexDirection="column" paddingX={1}>
        <Text color={theme.error} wrap="wrap">
          {`✖ ${loadError ?? ""}`}
        </Text>
        <Text> </Text>
        <Text color={theme.faint}>{t("ws.keys")}</Text>
      </Box>
    );
  }

  if (phase === "path") {
    return (
      <PromptScreen
        key="workspace-path"
        columns={columns}
        rows={rows}
        title={t("ws.pathTitle")}
        details={[t("ws.pathHelp")]}
        error={pathError}
        hints={[
          ["Enter", t("ws.pathSubmit")],
          ["Esc", t("ws.back")],
        ]}
        onSubmit={(raw) => void submitPath(raw)}
        onCancel={() => setPhase(workspaces.length === 0 ? "path" : "list")}
      />
    );
  }

  const items: SelectItem<string>[] = [
    ...workspaces.map((workspace) => ({
      label: workspace.name,
      value: workspace.id,
      hint: workspaceHint(workspace),
    })),
    { label: t("ws.newLabel"), value: NEW_WORKSPACE },
  ];

  return (
    <Box flexDirection="column" paddingX={1}>
      <Text color={theme.accent} bold>
        {t("ws.title")}
      </Text>
      <Text color={theme.dim} wrap="wrap">
        {t("ws.hint")}
      </Text>
      <Text> </Text>
      <SelectList
        items={items}
        columns={columns}
        onSelect={(value) => {
          if (value === NEW_WORKSPACE) {
            setPathError(null);
            setPhase("path");
            return;
          }
          const workspace = workspaces.find((item) => item.id === value);
          if (workspace !== undefined) {
            finish({ kind: "chosen", workspace } satisfies WorkspacePickResult);
          }
        }}
      />
      <Text> </Text>
      <Text color={theme.faint}>{t("ws.keys")}</Text>
    </Box>
  );
}
