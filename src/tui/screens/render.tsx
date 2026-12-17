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
      // 空串的 `<Text>` 在 ink 里不占行（高度 0）：排版那一层把这一行算进去了（`computeChatLayout`
      // 的 pad、欢迎块那一条空行），画出来却少一行 —— 预算多出来的那一行于是坠到整帧末尾，
      // 键位提示就不在最后一行了。空行自己保证占一行：给一个空格。
      return <Text dimColor={dim}>{line.text === "" ? " " : line.text}</Text>;
    case "user-header":
      return (
        <Text color={theme.user} bold strikethrough={struck} dimColor={dim}>
          {line.text}
        </Text>
      );
    case "user-text":
      return (
        <Text strikethrough={struck} dimColor={dim} wrap="truncate">
          {line.text}
        </Text>
      );
    case "ai-header":
      return (
        <Text color={theme.brand[2]} bold strikethrough={struck} dimColor={dim}>
          {line.text}
        </Text>
      );
    case "reasoning":
      return (
        <Text color={theme.reasoning} italic strikethrough={struck} dimColor={dim} wrap="truncate">
          {line.text}
        </Text>
      );
    case "tool":
      return (
        <Text color={theme.tool} strikethrough={struck} dimColor={dim} wrap="truncate">
          {line.text}
        </Text>
      );
    case "content":
      return (
        <Text strikethrough={struck} dimColor={dim} wrap="truncate">
          {line.text}
        </Text>
      );
    case "notice":
      return (
        <Text color={theme.dim} strikethrough={struck} dimColor={dim} wrap="truncate">
          {line.text}
        </Text>
      );
    case "error":
      return (
        <Text color={theme.error} strikethrough={struck} dimColor={dim} wrap="truncate">
          {line.text}
        </Text>
      );
    default:
      return <Text dimColor={dim}>{line.text}</Text>;
  }
}
