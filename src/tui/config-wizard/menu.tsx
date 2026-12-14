import { Box, useCursor, useInput } from "ink";
import { theme } from "../theme.js";
import { SelectList, KeyHints, SelectItem } from "../components.js";
import { subAgentList, topLevelAgents, type AgentList } from "../../agents-store.js";
import { DEFAULT_MAX_TOOL_OUTPUT, summarizeEndpoints } from "../../config-editor.js";
import type { AppConfig, McpEntry } from "../../config.js";
import { mcpEntriesOf } from "../../mcp-command.js";
import { Header, WizardFrame, Row, textRows } from "./frame.js";
import { t } from "../../i18n/index.js";

export interface MenuStepProps {
  columns: number;
  rows: number;
  config: AppConfig;
  agents: AgentList;
  servers: readonly McpEntry[];
  /** MCP 那一项露不露（宿主装了 mcp 那一颗，并且这一段有项目 —— 判据在 `step-menu.tsx`） */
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

  const imageModels = config.imageModels ?? [];
  const defaultImage = imageModels.find((model) => model.id === config.defaultImageModel);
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
      label: t("wiz.menu.imageModels"),
      value: "imageModels",
      hint: t("wiz.menu.imageModelsSummary", {
        n: imageModels.length,
        name: defaultImage?.name ?? config.defaultImageModel ?? t("common.unsetPlain"),
      }),
    },
    // 露不露是上面那一对判据的事，这里只按它画：没装 mcp 那一颗时那三条过程会答
    // `procedure-missing`，没有项目时问不了 —— 两种情况下先把入口画出来再让人撞上，比不露差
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
      hint: t("wiz.menu.agentsSummary", {
        agent: topLevelAgents(agents).length,
        sub: subAgentList(agents).length,
      }),
    },
    {
      label: t("wiz.menu.defaults"),
      value: "defaults",
      hint: t("wiz.menu.defaultsSummary", {
        agent: config.defaultAgent ?? t("common.unsetPlain"),
        model: config.defaultMigrationModel ?? t("common.unsetPlain"),
      }),
    },
    {
      label: t("wiz.menu.maxToolOutput"),
      value: "maxToolOutput",
      hint: t("wiz.menu.maxToolOutputSummary", {
        n: config.maxToolOutput ?? DEFAULT_MAX_TOOL_OUTPUT,
      }),
    },
    {
      label: t("wiz.menu.done"),
      value: "done",
      hint: savedCount > 0 ? t("wiz.menu.savedCount", { n: savedCount }) : t("wiz.menu.backToChat"),
    },
  ];

  const headerRows: Row[] = [
    ...textRows(t("wiz.menu.title"), columns, theme.highlight, true),
    ...(notice ? textRows(`✔ ${notice}`, columns, theme.ok) : []),
  ];
  const contentLines = headerRows.length + 1 + items.length + 1;

  return (
    <WizardFrame columns={columns} rows={rows} contentLines={contentLines}>
      <Header rows={headerRows} />
      <Box marginTop={1}>
        <SelectList items={items} onSelect={onPick} columns={columns} />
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
