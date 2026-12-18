import { Text } from "ink";
import { theme } from "../theme.js";
import { RLine, type LineKind } from "./lines.js";

function baseColor(kind: LineKind): string | undefined {
  switch (kind) {
    case "user-header":
      return theme.user;
    case "ai-header":
      return theme.brand[2];
    case "reasoning":
      return theme.reasoning;
    case "tool":
      return theme.tool;
    case "content":
      return undefined;
    case "brief":
      return theme.dim;
    case "notice":
      return theme.dim;
    case "error":
      return theme.error;
    default:
      return undefined;
  }
}

export function LineView({ line, dim }: { line: RLine; dim?: boolean }) {
  const struck = line.struck ?? false;
  /**
   * 行首那个字：空串的 `<Text>` 在 ink 里高度是 0（不占行）。排版那一层（`computeChatLayout`）把每一行
   * 都算进预算了 —— 少画一行，多出来的那一行就坠到整帧末尾（键位提示底下多一行空行，消息里的
   * markdown 空行有几条就多几行）。空行自己给一个空格，保证占一行。
   */
  const text = line.text === "" ? " " : line.text;
  if (line.spans && line.spans.length) {
    return (
      <Text
        color={baseColor(line.kind)}
        italic={line.kind === "reasoning"}
        strikethrough={struck}
        dimColor={dim}
        wrap="truncate"
      >
        {line.spans.map((span, i) => (
          <Text
            key={i}
            color={span.color}
            dimColor={dim === true || span.dim}
            bold={span.bold}
            italic={span.italic}
          >
            {span.text}
          </Text>
        ))}
      </Text>
    );
  }
  switch (line.kind) {
    case "gap":
      return <Text dimColor={dim}>{text}</Text>;
    case "user-header":
      return (
        <Text color={theme.user} bold strikethrough={struck} dimColor={dim}>
          {text}
        </Text>
      );
    case "user-text":
      return (
        <Text strikethrough={struck} dimColor={dim} wrap="truncate">
          {text}
        </Text>
      );
    case "ai-header":
      return (
        <Text color={theme.brand[2]} bold strikethrough={struck} dimColor={dim}>
          {text}
        </Text>
      );
    case "reasoning":
      return (
        <Text color={theme.reasoning} italic strikethrough={struck} dimColor={dim} wrap="truncate">
          {text}
        </Text>
      );
    case "tool":
      return (
        <Text color={theme.tool} strikethrough={struck} dimColor={dim} wrap="truncate">
          {text}
        </Text>
      );
    case "content":
      return (
        <Text strikethrough={struck} dimColor={dim} wrap="truncate">
          {text}
        </Text>
      );
    case "brief":
      return (
        <Text color={theme.dim} strikethrough={struck} dimColor={dim} wrap="truncate">
          {text}
        </Text>
      );
    case "notice":
      return (
        <Text color={theme.dim} strikethrough={struck} dimColor={dim} wrap="truncate">
          {text}
        </Text>
      );
    case "error":
      return (
        <Text color={theme.error} strikethrough={struck} dimColor={dim} wrap="truncate">
          {text}
        </Text>
      );
    default:
      return <Text dimColor={dim}>{text}</Text>;
  }
}
