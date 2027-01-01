import { Text } from "ink";
import { theme } from "../../theme.js";
import { RLine, type LineKind } from "./lines.js";

function baseColor(kind: LineKind): string | undefined {
  switch (kind) {
    case "user-header":
      return theme.user;
    case "ai-header":
      return theme.brand[2];
    case "status":
      return theme.dim;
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
    case "status":
      return (
        <Text color={theme.dim} strikethrough={struck} dimColor={dim} wrap="truncate">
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
