import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { DEFAULT_LOCALE, setLocale, t } from "../i18n/index.js";
import { useTempAiZenDir } from "../test-support/temp-dir.js";
import { offlineHost } from "./offline-host.js";

const zen = useTempAiZenDir("aiz-offline-host-");

beforeEach(() => {
  zen.pin();
  setLocale("zh");
});
afterAll(() => {
  setLocale(DEFAULT_LOCALE);
  zen.cleanup();
});

describe("没连上宿主的那一个空壳：界面能用，过程一律挡回", () => {
  it("自报的事实：module 与过程都是空的、标着 offline、版本未知", () => {
    const host = offlineHost({ mode: "local" });

    expect(host.offline).toBe(true);
    expect(host.mode).toBe("local");
    expect(host.url).toBe("");
    expect(host.version).toBe("unknown");
    expect(host.modules).toEqual([]);
    expect(host.procedures).toEqual([]);
    expect(host.gone).toBe(true);
    expect(host.paths.dataRoot).toBe(zen.dir);
  });

  it("远端那一格：地址跟着带回来（管宿主时要知道不能在本机下手）", () => {
    const host = offlineHost({ mode: "remote", url: "wss://ai-zen.example.com/ai-zen" });

    expect(host.mode).toBe("remote");
    expect(host.url).toBe("wss://ai-zen.example.com/ai-zen");
  });

  it("任何一条过程都被一句「没有连上宿主」挡回（不是静默 undefined，也不是别的错）", async () => {
    const { client } = offlineHost({ mode: "local" });

    await expect(client.settings.get.query()).rejects.toThrow(t("host.notConnected"));
    await expect(client.session.list.query({})).rejects.toThrow(t("host.notConnected"));
    await expect(client.upgrades.upgrade.mutate({ version: "9.9.9" })).rejects.toThrow(
      t("host.notConnected"),
    );
  });

  it("订阅那一条当场就抛（不给出一个永远不会来的流）", () => {
    const { client } = offlineHost({ mode: "local" });

    expect(() => client.session.watch.subscribe()).toThrow(t("host.notConnected"));
  });

  it("不是 thenable：`await` 它不会死等", async () => {
    const { client } = offlineHost({ mode: "local" });

    expect((client as unknown as { then?: unknown }).then).toBeUndefined();
    await expect(Promise.resolve(client)).resolves.toBe(client);
  });
});
