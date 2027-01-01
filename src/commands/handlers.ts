import { failureText } from "../failure.js";
import { t } from "../i18n/index.js";
import type { ChatSession } from "../session.js";
import { type ChatCommandHost, type CommandContext, type CommandHandler } from "./context.js";
import { hostCommands } from "./host.js";
import { modelCommands } from "./model.js";
import { findCommand, parseCommandArgs, type CommandName } from "./registry.js";
import { sessionCommands } from "./session.js";
import { uiCommands } from "./ui.js";

export { moveAfterGone } from "./context.js";
export type {
  ChatCommandHost,
  CommandExitValue,
  CommandFlowHost,
  CommandHostFacts,
  CommandSessionHost,
  CommandUiHost,
} from "./context.js";

const HANDLERS: Record<CommandName, CommandHandler> = {
  ...sessionCommands,
  ...modelCommands,
  ...hostCommands,
  ...uiCommands,
};

export async function runCommand(name: string, raw: string, host: ChatCommandHost): Promise<void> {
  const command = findCommand(name);
  if (command === undefined) {
    host.notice(t("cmd.unknown", { cmd: raw }), "error");
    return;
  }
  const canonical = command.name;
  if (host.session === null && command.sessionless !== true) {
    host.notice(t("cmd.needsSession", { name: `/${canonical}` }), "error");
    return;
  } // 忙闲读 state，不读 status：status 的 unknown 不是「闲」，拿它判会把看不见的会话放行、然后被宿主拒
  const state = host.session?.state ?? null;
  if (command.needsIdle === true && state === "working") {
    host.notice(t("cmd.needsIdle", { name: `/${canonical}` }), "error");
    return;
  }
  const context: CommandContext = {
    ...host,
    session: host.session as ChatSession,
    name: canonical,
    raw,
    args: parseCommandArgs(raw),
    push: (text, tone = "info") => host.notice(text, tone),
  };
  try {
    await HANDLERS[canonical](context);
  } catch (error: unknown) {
    host.notice(t("cmd.failed", { name: canonical, error: failureText(error) }), "error");
  }
}
