import { Box, Text, useApp, useInput, useWindowSize } from "ink";
import { useEffect, useRef, useState } from "react";
import { t } from "../../i18n/index.js";
import type { HostConnection, WorkspaceSnapshot } from "../../session/types.js";
import { listWorkspaces, useOrRegisterWorkspace, workspaceHint } from "../../workspace.js";
import { SelectList, Spinner, type SelectItem } from "../components.js";
import { theme } from "../theme.js";
import { PromptScreen } from "../config-wizard/index.js";

export type WorkspacePickResult =
  { kind: "chosen"; workspace: WorkspaceSnapshot } | { kind: "exit" };

const NEW_WORKSPACE = "__new__";

export interface WorkspacePickScreenProps {
  connection: Pick<HostConnection, "api">;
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
        setLoadError(error instanceof Error ? error.message : String(error));
        setPhase("failed");
      }
    })();
  }, [props.connection]);

  const submitPath = async (raw: string) => {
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
      setPathError(error instanceof Error ? error.message : String(error));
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
        onCancel={() => setPhase("list")}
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
          if (workspace) finish({ kind: "chosen", workspace } satisfies WorkspacePickResult);
        }}
      />
      <Text> </Text>
      <Text color={theme.faint}>{t("ws.keys")}</Text>
    </Box>
  );
}
