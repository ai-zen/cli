export const PASTE_ENABLE = "\u001b[?2004h";
export const PASTE_DISABLE = "\u001b[?2004l";

export function enableBracketedPaste(stream: NodeJS.WriteStream = process.stdout): void {
  stream.write(PASTE_ENABLE);
}

export function disableBracketedPaste(stream: NodeJS.WriteStream = process.stdout): void {
  stream.write(PASTE_DISABLE);
}

const PASTE_START = "[200~";
const PASTE_END = "[201~";

function afterStart(chunk: string): string | null {
  const at = chunk.indexOf(PASTE_START);
  return at === -1 ? null : chunk.slice(at + PASTE_START.length);
}

export function normalizePastedText(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\n+$/, "");
}

export type PasteFeed = { kind: "none" } | { kind: "pending" } | { kind: "text"; text: string };

export class PasteAssembler {
  private buffer: string | null = null;

  get collecting(): boolean {
    return this.buffer !== null;
  }

  feed(chunk: string): PasteFeed {
    if (this.buffer !== null) {
      const joined = this.buffer + chunk;
      return this.close(joined);
    }

    const started = afterStart(chunk);
    if (started !== null) return this.close(started);

    return { kind: "none" };
  }

  private close(payload: string): PasteFeed {
    const end = payload.indexOf(PASTE_END);
    if (end === -1) {
      this.buffer = payload;
      return { kind: "pending" };
    }
    this.buffer = null;
    return { kind: "text", text: normalizePastedText(payload.slice(0, end)) };
  }
}
