type RunMode = "stdio" | "tui";

export interface TtyState {
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
}

export type Invocation =
  | { kind: "hook"; action: "install" | "uninstall" | "usage"; invalidAction?: string }
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "server-status"; serverUrl?: string }
  | { kind: "stdio"; instruction: string; save: boolean; serverUrl?: string }
  | { kind: "tui"; initialPrompt?: string; newSession?: boolean; serverUrl?: string }
  | { kind: "tui-rejected" };

const HOOK_ACTIONS = new Set(["install", "uninstall"]);

export function decideMode(tty: TtyState, hasArgs: boolean): RunMode {
  if (hasArgs) return "stdio";
  if (!tty.stdinIsTTY || !tty.stdoutIsTTY) return "stdio";
  return "tui";
}

interface ParsedFlags {
  readonly positional: string[];
  readonly save: boolean;
  readonly wantHelp: boolean;
  readonly wantVersion: boolean;
  readonly wantServerStatus: boolean;
  readonly wantTui: boolean;
  readonly wantNew: boolean;
  readonly serverUrl: string | undefined;
  readonly promptOnly: boolean;
}

function parseFlags(argv: string[]): ParsedFlags {
  const positional: string[] = [];
  let save = false;
  let wantHelp = false;
  let wantVersion = false;
  let wantServerStatus = false;
  let wantTui = false;
  let wantNew = false;
  let serverUrl: string | undefined;
  let passthrough = false;
  let promptOnly = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (passthrough) {
      positional.push(arg);
      continue;
    }
    if (arg === "--") {
      passthrough = true;
      promptOnly = true;
      continue;
    }
    if (arg === "-p" || arg === "--print") {
      positional.push(argv[index + 1] ?? "");
      promptOnly = true;
      index += 1;
      continue;
    }
    if (arg === "--save") {
      save = true;
      continue;
    }
    if (arg === "--server") {
      serverUrl = argv[index + 1] ?? "";
      index += 1;
      continue;
    }
    if (arg === "--tui") {
      wantTui = true;
      continue;
    }
    if (arg === "--new") {
      wantNew = true;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      wantHelp = true;
      continue;
    }
    if (arg === "--version" || arg === "-v") {
      wantVersion = true;
      continue;
    }
    if (arg === "--server-status") {
      wantServerStatus = true;
      continue;
    }
    positional.push(arg);
  }

  return {
    positional,
    save,
    wantHelp,
    wantVersion,
    wantServerStatus,
    wantTui,
    wantNew,
    serverUrl,
    promptOnly,
  };
}

function classifyInvocation(flags: ParsedFlags, tty: TtyState): Invocation {
  const { positional, promptOnly, serverUrl } = flags;
  if (!promptOnly && positional[0] === "hook") {
    const action = positional[1];
    if (action && HOOK_ACTIONS.has(action))
      return { kind: "hook", action: action as "install" | "uninstall" };
    if (action === undefined) return { kind: "hook", action: "usage" };
    return { kind: "hook", action: "usage", invalidAction: action };
  }
  if (flags.wantServerStatus) return { kind: "server-status", serverUrl };
  if (flags.wantHelp) return { kind: "help" };
  if (flags.wantVersion) return { kind: "version" };
  if (!promptOnly && positional.length === 1 && positional[0] === "help") return { kind: "help" };
  if (!promptOnly && positional.length === 1 && positional[0] === "version")
    return { kind: "version" };

  const instruction = positional.join(" ").trim();

  if (flags.wantTui) {
    if (!tty.stdinIsTTY || !tty.stdoutIsTTY) return { kind: "tui-rejected" };
    return {
      kind: "tui",
      initialPrompt: instruction || undefined,
      newSession: flags.wantNew || undefined,
      serverUrl,
    };
  }

  const mode = decideMode(tty, positional.length > 0);
  if (mode === "tui") return { kind: "tui", newSession: flags.wantNew || undefined, serverUrl };
  return { kind: "stdio", instruction, save: flags.save, serverUrl };
}

export function resolveInvocation(argv: string[], tty: TtyState): Invocation {
  return classifyInvocation(parseFlags(argv), tty);
}
