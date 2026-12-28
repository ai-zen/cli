import { pathsFor } from "@ai-zen/agents-sdk";

import { cliEnv } from "../env.js";
import { t } from "../i18n/index.js";
import type { HostHandles } from "../server-client/index.js";

// 没连上宿主的主界面：每一条过程都被一句「未连上宿主」挡回，界面与管宿主的命令照常
export function offlineHost(input: { mode: "local" | "remote"; url?: string }): HostHandles {
  return {
    mode: input.mode,
    url: input.url ?? "",
    version: "unknown",
    paths: pathsFor(cliEnv().aiZenDir),
    modules: [],
    procedures: [],
    launcher: undefined,
    gone: true,
    offline: true,
    client: offlineClient(),
    close: async () => {},
  };
}

function offlineClient(): HostHandles["client"] {
  return nodeOf() as HostHandles["client"];
}

function nodeOf(): unknown {
  return new Proxy(Object.create(null) as Record<string, unknown>, {
    get(_target, property) {
      if (typeof property !== "string") return undefined;
      // then 要让出去：不然这个代理会被当成 thenable，await 它就成了死等
      if (property === "then") return undefined;
      if (property === "query" || property === "mutate") return notConnected;
      if (property === "subscribe") {
        return () => {
          throw notConnectedError();
        };
      }
      return nodeOf();
    },
  });
}

async function notConnected(): Promise<never> {
  throw notConnectedError();
}

function notConnectedError(): Error {
  return new Error(t("host.notConnected"));
}
