import { createLowlight, common } from "lowlight";
import type { Root, RootContent } from "hast";

const lowlight = createLowlight(common);

export interface HlToken {
  text: string;
  scope: string;
}

type CodeSegment = { type: "text"; text: string } | { type: "code"; lang?: string; text: string };

function shortScope(className: string): string {
  return className.replace(/^hljs-/, "");
}

function walk(nodes: RootContent[], scope: string, out: HlToken[]): void {
  for (const node of nodes) {
    if (node.type === "text") {
      if (node.value) out.push({ text: node.value, scope });
    } else if (node.type === "element") {
      const classNames = (node.properties?.className as string[] | undefined) ?? [];
      const next = classNames.length ? shortScope(classNames[classNames.length - 1]!) : scope;
      walk(node.children as RootContent[], next, out);
    }
  }
}

const cache = new Map<string, HlToken[]>();
const CACHE_LIMIT = 512;

function memo(key: string, produce: () => HlToken[]): HlToken[] {
  const hit = cache.get(key);
  if (hit) return hit;
  const value = produce();
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(key, value);
  return value;
}

export function highlightCode(code: string, lang?: string): HlToken[] {
  const language = (lang ?? "").trim().toLowerCase();
  if (!language || !code) return code ? [{ text: code, scope: "" }] : [];
  return memo(`${language}\u0000${code}`, () => {
    try {
      const root = lowlight.highlight(language, code) as unknown as Root;
      const out: HlToken[] = [];
      walk(root.children, "", out);
      return out.length ? out : [{ text: code, scope: "" }];
    } catch {
      return [{ text: code, scope: "" }];
    }
  });
}

export function highlightJson(code: string): HlToken[] {
  return highlightCode(code, "json");
}

const FENCE_RE = /^\s*```(.*)$/;

export function splitFences(text: string): CodeSegment[] {
  const segments: CodeSegment[] = [];
  let buf: string[] = [];
  let mode: "text" | "code" = "text";
  let lang: string | undefined;
  const flush = () => {
    if (buf.length) {
      segments.push(
        mode === "code"
          ? { type: "code", lang, text: buf.join("\n") }
          : { type: "text", text: buf.join("\n") },
      );
    }
    buf = [];
  };
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const m = FENCE_RE.exec(line);
    if (m) {
      flush();
      if (mode === "text") {
        mode = "code";
        lang = m[1]!.trim() || undefined;
      } else {
        mode = "text";
        lang = undefined;
      }
    } else {
      buf.push(line);
    }
  }
  flush();
  return segments;
}
