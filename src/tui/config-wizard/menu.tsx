import { Box, useCursor, useInput } from "ink";
import { theme } from "../theme.js";
import { SelectList, KeyHints, SelectItem } from "../components.js";
import type { AgentList } from "../../agents-store.js";
import { summarizeEndpoints } from "../../config-editor.js";
import type { AppConfig, McpEntry } from "../../config.js";
import { mcpEntriesOf } from "../../mcp-command.js";
import { Header, WizardFrame, Row, textRows } from "./frame.js";
import { t } from "../../i18n/index.js";

interface MenuStepProps {
  columns: number;
  rows: number;
  config: AppConfig;
  agents: AgentList;
  servers: readonly McpEntry[];
  mcpUsable: boolean;
  savedCount: number;
  notice?: string | null;
  onPick: (action: string) => void;
  onClose: () => void;
}

export function MenuStep({
  columns,
  rows,
  config,
  agents,
  servers,
  mcpUsable,
  savedCount,
  notice,
  onPick,
  onClose,
}: MenuStepProps) {
  const { setCursorPosition } = useCursor();
  setCursorPosition(undefined);
  useInput((char, key) => {
    if (key.escape || (key.ctrl && char === "c")) onClose();
  });

  const image_models = config.image_models ?? [];
  const defaultImage = image_models.find((model) => model.id === config.default_image_model);
  const items: SelectItem<string>[] = [
    {
      label: t("wiz.menu.endpoints"),
      value: "endpoints",
      hint: summarizeEndpoints(config),
    },
    {
      label: t("wiz.menu.models"),
      value: "models",
      hint: t("wiz.menu.count", { n: config.models.length }),
    },
    {
      label: t("wiz.menu.image_models"),
      value: "image_models",
      hint: t("wiz.menu.imageModelsSummary", {
        n: image_models.length,
        name: defaultImage?.name ?? config.default_image_model ?? t("common.unsetPlain"),
      }),
    },
    ...(mcpUsable
      ? [
          {
            label: t("wiz.menu.mcp"),
            value: "mcp",
            hint: t("wiz.menu.mcpSummary", {
              user: mcpEntriesOf(servers, "user").length,
              workspace: mcpEntriesOf(servers, "workspace").length,
            }),
          },
        ]
      : []),
    {
      label: t("wiz.menu.agents"),
      value: "agents",
      hint: t("wiz.menu.agentsSummary", { agent: agents.agents.length }),
    },
    {
      label: t("wiz.menu.settings"),
      value: "settings",
      hint: t("wiz.menu.settingsSummary"),
    },
    {
      label: t("wiz.menu.plugins"),
      value: "plugins",
      hint: t("wiz.menu.pluginsSummary"),
    },
    {
      label: t("wiz.menu.done"),
      value: "done",
      hint: savedCount > 0 ? t("wiz.menu.savedCount", { n: savedCount }) : t("wiz.menu.backToChat"),
    },
  ];

  const headerRows: Row[] = [
    ...textRows(t("wiz.menu.title"), columns, theme.accent, true),
    ...(notice ? textRows(`✔ ${notice}`, columns, theme.ok) : []),
  ];
  const contentLines = headerRows.length + 1 + items.length + 1;

  return (
    <WizardFrame columns={columns} rows={rows} contentLines={contentLines}>
      <Header rows={headerRows} />
      <Box marginTop={1} paddingX={1}>
        <SelectList items={items} onSelect={onPick} columns={Math.max(8, columns - 2)} />
      </Box>
      <KeyHints
        hints={[
          ["↑ ↓", t("ui.select")],
          ["Enter", t("ui.confirm")],
          ["Esc", t("wiz.menu.doneReturn")],
        ]}
      />
    </WizardFrame>
  );
}
