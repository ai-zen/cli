import { cliEnv } from "../env.js";
import { failureText } from "../failure.js";
import { readHostStatus, waitForHostReturn } from "../host-status.js";
import { t } from "../i18n/index.js";
import {
  localHostFacts,
  pinAndStopLocalHost,
  pinnedLocalHostVersion,
  resolveHostUpdate,
} from "../local-host-control.js";
import { parseMcpScope, pickStartScope } from "../mcp-command.js";
import { runNpm as defaultRunNpm } from "../npm.js";
import type { WorkspaceReload } from "../session.js";
import { CLI_VERSION } from "../version.js";
import {
  confirmCommand,
  rowOf,
  type ChatCommandHost,
  type CommandContext,
  type CommandHandler,
} from "./context.js";
import type { CommandName } from "./registry.js";

const cmdReload: CommandHandler = async ({ session, push }) => {
  const report = await session.reload();
  push(reloadLines(report).join("\n"));
};

function reloadLines(report: WorkspaceReload): string[] {
  const lines = [report.live ? t("cmd.reload.done") : t("cmd.reload.idle")];
  const stale = report.not_refreshed.filter((one) => one.live).map((one) => one.cwd);
  if (stale.length > 0) {
    lines.push(t("cmd.reload.stale", { cwds: stale.join(t("common.listSeparator")) }));
  }
  if (report.errors.length > 0) {
    lines.push(
      t("cmd.reload.errors", { reasons: report.errors.map((item) => item.reason).join("；") }),
    );
  }
  return lines;
}

const cmdMcp: CommandHandler = async ({ session, client, push, args, openWizard }) => {
  const rawScope = args[0];
  const explicit = parseMcpScope(rawScope);
  if (rawScope && !explicit) {
    push(t("cmd.mcp.unknownScope", { scope: rawScope }), "error");
    return;
  }
  let scope = explicit;
  if (scope === null) {
    const { servers } = await client.mcp.servers.list.query({
      workspace_id: rowOf(session).workspace_id,
    });
    scope = pickStartScope(servers);
  }
  await openWizard({ kind: "mcp", scope });
};

const cmdKey: CommandHandler = async ({ openKeyEditor }) => {
  await openKeyEditor();
};

async function confirmUpgrade(
  deps: Pick<ChatCommandHost, "pick">,
  push: ChatCommandHost["notice"],
  current: string,
  target: string,
): Promise<boolean> {
  return await confirmCommand(
    { pick: deps.pick, push },
    {
      title: t("cmd.upgrade.confirmTitle", {
        current,
        target,
        installing: t("download.stage.installing"),
        starting: t("download.stage.starting"),
      }),
      confirm: t("cmd.upgrade.confirm"),
      cancel: t("cmd.upgrade.cancel"),
      cancelled: t("cmd.upgrade.cancelled", { current }),
    },
  );
}

async function pinAndStopAfterGone(
  deps: Pick<CommandContext, "push" | "exit">,
  target: string,
): Promise<void> {
  const stopped = await pinAndStopLocalHost(target);
  if (stopped.kind === "failed") {
    deps.push(t("cmd.upgrade.stopFailed", { version: target, error: stopped.why }), "error");
    return;
  }
  if (stopped.kind === "not-running")
    deps.push(t("cmd.upgrade.pinnedNotRunning", { version: target }));
  deps.exit({ backToConnect: t("cmd.upgrade.offlineDone", { version: target }) });
}

async function waitForRemoteUpgrade(
  deps: Pick<CommandContext, "push" | "exit" | "waitHost">,
  version: string,
): Promise<void> {
  deps.push(t("cmd.upgrade.waiting", { version }));
  const wait = deps.waitHost ?? ((wanted: string) => waitForHostReturn(cliEnv(), wanted));
  const outcome = await wait(version);
  if (outcome.kind === "returned") {
    deps.exit({ backToConnect: t("cmd.upgrade.remoteDone", { version: outcome.version }) });
    return;
  }
  if (outcome.kind === "wrong-version") {
    deps.exit({
      backToConnect: t("cmd.upgrade.remoteWrongVersion", {
        version,
        actual: outcome.version,
      }),
    });
    return;
  }
  deps.exit({
    backToConnect: t("cmd.upgrade.remoteNotBack", {
      version,
      seconds: Math.max(1, Math.round(outcome.waitedMs / 1000)),
    }),
  });
}

const cmdUpgrade: CommandHandler = async ({
  client,
  push,
  exit,
  runNpm,
  pick,
  hostMode,
  hostLauncher,
  waitHost,
  modules,
}) => {
  const npm = runNpm ?? defaultRunNpm;

  if (hostMode !== "local" && hostLauncher !== true) {
    push(t("cmd.upgrade.remoteHost"), "error");
    return;
  }

  push(t("download.stage.resolving"));
  let offline = false;
  const update = await resolveHostUpdate(npm, async () => {
    const status = await readHostStatus(cliEnv());
    if (!status.running && hostMode !== "local") return { failed: status.reason };
    const stoppedRunning = !status.running;
    offline = stoppedRunning;
    return stoppedRunning
      ? (localHostFacts().version ?? pinnedLocalHostVersion() ?? t("cmd.upgrade.unknownVersion"))
      : status.host.version;
  });
  if (update.kind === "failed") {
    push(update.reason, "error");
    return;
  }
  if (update.kind === "newest") {
    push(t("cmd.upgrade.newest", { version: update.current }));
    return;
  }
  const { current, target } = update;
  push(t("cmd.upgrade.found", { current, target }));

  if (!(await confirmUpgrade({ pick }, push, current, target))) return;

  push(t("cmd.upgrade.handoff", { version: target }));
  let accepted: { version: string } | null = null;
  let rejected: string | null = null;
  try {
    accepted = await client.upgrades.upgrade.mutate({ version: target });
  } catch (error: unknown) {
    rejected = failureText(error);
  }
  if (accepted === null) {
    // 宿主自己接不了这一单：没连上，或者它的自述里根本没有 upgrades 那一颗（旧版本、握手失败）
    const hostCanUpgrade = !offline && (modules === undefined || modules.includes("upgrades"));
    if (hostMode !== "local" || hostCanUpgrade) {
      push(
        t("cmd.upgrade.rejected", {
          version: target,
          error: rejected ?? "",
          current,
        }),
        "error",
      );
      return;
    }
    // 本机这一台由 cli 替它做：记下下次启动的版本并把它停掉
    await pinAndStopAfterGone({ push, exit }, target);
    return;
  }
  if (hostMode === "local") {
    exit({ backToConnect: t("cmd.upgrade.backToConnect", { version: accepted.version }) });
    return;
  }
  await waitForRemoteUpgrade({ push, exit, waitHost }, accepted.version);
};

const cmdVersion: CommandHandler = async ({ push }) => {
  const unknown = t("cmd.version.hostUnknown");
  const status = await readHostStatus(cliEnv());
  push(
    t("cmd.version.line", {
      cli: CLI_VERSION,
      host: status.running ? status.host.version : unknown,
      sdk: status.running ? status.host.sdk : unknown,
      core: status.running ? status.host.core : unknown,
    }),
  );
};

const cmdShutdown: CommandHandler = async ({ client, push, pick, exit }) => {
  const confirmed = await confirmCommand(
    { pick, push },
    {
      title: t("cmd.shutdown.title"),
      confirm: t("cmd.shutdown.confirm"),
      cancel: t("cmd.shutdown.cancel"),
      cancelled: t("cmd.shutdown.cancelled"),
    },
  );
  if (!confirmed) return;
  await client.host.shutdown.mutate();
  exit({ backToConnect: t("cmd.shutdown.done") });
};

export const hostCommands = {
  mcp: cmdMcp,
  key: cmdKey,
  reload: cmdReload,
  upgrade: cmdUpgrade,
  version: cmdVersion,
  shutdown: cmdShutdown,
} satisfies Partial<Record<CommandName, CommandHandler>>;
