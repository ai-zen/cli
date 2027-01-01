import { CLI_VERSION, CORE_VERSION, SDK_VERSION } from "../../version.js";
import { t } from "../../i18n/index.js";
import { displayWidth } from "../text.js";
import { logoGradientColors, pickLogo, theme } from "../../theme.js";
import { spanLine, type RLine, type Span } from "./lines.js";

export function welcomeLines({ columns }: { columns: number }): RLine[] {
  const logo = pickLogo(columns);
  const colors = logoGradientColors(logo, 0);
  const tagline = t("welcome.tagline");
  const versions = `v${CLI_VERSION} · sdk ${SDK_VERSION} · core ${CORE_VERSION}`;

  const center = (text: string) =>
    " ".repeat(Math.max(0, Math.floor((columns - displayWidth(text)) / 2)));

  const lines: RLine[] = logo.map((line, i) => {
    const spans: Span[] = [{ text: center(line) }];
    for (const [x, ch] of [...line].entries()) spans.push({ text: ch, color: colors[i]?.[x] });
    return spanLine(`welcome-logo-${i}`, "content", spans);
  });

  lines.push({ key: "welcome-gap", kind: "gap", text: "" });
  lines.push(
    spanLine("welcome-tagline", "content", [
      { text: center(tagline) },
      { text: tagline, color: theme.accent },
    ]),
  );
  lines.push(
    spanLine("welcome-versions", "content", [
      { text: center(versions) },
      { text: versions, color: theme.dim },
    ]),
  );
  return lines;
}
