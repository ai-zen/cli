import { useState } from "react";
import { INNER_INSET, MIN_CONTENT_COLUMNS } from "../layout-constants.js";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Box, Text, useApp, useCursor, useInput } from "ink";
import { theme } from "../../theme.js";
import { KeyHints } from "../components.js";
import { wrapText } from "../text.js";
import { openInSystemEditor, systemEditorCommand } from "../../system-editor.js";
import { Header, WizardFrame, Row, textRows } from "../frame.js";
import { ListStep } from "./list.js";
import { t } from "../../i18n/index.js";
import { failureText } from "../../failure.js";

export type OpenEditor = (editor: string, file: string) => void | Promise<void>;

interface PromptEditorScreenProps {
  columns: number;
  rows: number;
  title: string;
  subtitle?: string;
  text: string;
  ext?: string;
  notice?: string | null;
  openEditor?: OpenEditor;
  confirm?: { title: string; cost: readonly string[] };
  onSave: (text: string) => Promise<string | null>;
  onBack: () => void;
}

export function PromptEditorScreen({
  columns,
  rows,
  title,
  subtitle,
  text,
  ext = "md",
  notice,
  openEditor,
  confirm,
  onSave,
  onBack,
}: PromptEditorScreenProps) {
  const { setCursorPosition } = useCursor();
  const { suspendTerminal } = useApp();
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const current = draft ?? text;

  const commit = async (edited: string) => {
    try {
      const failure = await onSave(edited);
      if (failure) {
        setPending(null);
        setError(failure);
        return;
      }
      setDraft(null);
      setPending(null);
    } catch (cause: unknown) {
      setPending(null);
      setError(
        t("wiz.openEditorFailed", {
          error: failureText(cause),
        }),
      );
    }
  };

  const launch = async () => {
    setError(null);
    setHint(null);
    const before = current;
    const file = join(tmpdir(), `aizen-edit-${Date.now()}.${ext}`);
    try {
      writeFileSync(file, before, "utf-8");
      await suspendTerminal(() => (openEditor ?? openInSystemEditor)(systemEditorCommand(), file));
      const edited = readFileSync(file, "utf-8").replace(/\r\n/g, "\n").trimEnd();
      if (edited === before) {
        setHint(t("wiz.editorUnchanged"));
        return;
      }
      setDraft(edited);
      if (confirm) {
        setPending(edited);
        return;
      }
      await commit(edited);
    } catch (cause: unknown) {
      setError(
        t("wiz.openEditorFailed", {
          error: failureText(cause),
        }),
      );
    } finally {
      try {
        unlinkSync(file);
      } catch {}
    }
  };

  setCursorPosition(undefined);
  useInput(
    (char, key) => {
      if (key.escape || (char === "c" && key.ctrl)) onBack();
      else if (key.return && !busy) {
        setBusy(true);
        void launch().finally(() => setBusy(false));
      }
    },
    { isActive: !busy && pending === null },
  );

  if (pending !== null && confirm) {
    const waiting = pending;
    return (
      <ListStep
        columns={columns}
        rows={rows}
        title={confirm.title}
        subtitle={confirm.cost.join("\n")}
        items={[
          { label: t("common.yes"), value: "yes" },
          { label: t("common.no"), value: "no" },
        ]}
        onPick={(picked) => {
          if (picked === "yes") void commit(waiting);
          else setPending(null);
        }}
        onCancel={() => setPending(null)}
      />
    );
  }

  const headerRows: Row[] = [
    ...textRows(title, columns, theme.accent, true),
    ...(subtitle ? textRows(subtitle, columns, theme.dim) : []),
    ...(notice ? textRows(`✔ ${notice}`, columns, theme.ok) : []),
    ...(hint ? textRows(`· ${hint}`, columns, theme.dim) : []),
    ...(error ? textRows(`✖ ${error}`, columns, theme.error) : []),
  ];
  const previewBudget = Math.max(3, Math.max(1, rows) - headerRows.length - 3);
  const preview = current
    ? wrapText(current, Math.max(MIN_CONTENT_COLUMNS, columns - INNER_INSET)).slice(
        0,
        previewBudget,
      )
    : [t("common.empty")];
  const contentLines = headerRows.length + 1 + preview.length + 1;

  return (
    <WizardFrame columns={columns} rows={rows} contentLines={contentLines}>
      <Header rows={headerRows} />
      <Box marginTop={1} flexDirection="column" paddingX={1}>
        {preview.map((line, index) => (
          <Text key={index} color={theme.assistant} wrap="truncate">
            {line}
          </Text>
        ))}
      </Box>
      <KeyHints
        hints={[
          ["Enter", busy ? t("wiz.editorBusy") : t("wiz.openSystemEditor")],
          ["Esc", t("ui.back")],
        ]}
      />
    </WizardFrame>
  );
}
