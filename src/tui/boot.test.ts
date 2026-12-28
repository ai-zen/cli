import { afterEach, describe, expect, it } from "vitest";

import { DEFAULT_LOCALE, setLocale, t } from "../i18n/index.js";
import type { HostHandles } from "../server-client/index.js";
import { fakeClient } from "../test-support/fake-client.js";
import { settingRows } from "../test-support/settings.js";
import { planTarget } from "./boot.js";

afterEach(() => setLocale(DEFAULT_LOCALE));

function hostOf(answer: (procedure: string) => unknown): HostHandles {
  const { client } = fakeClient((procedure) => answer(procedure));
  return { client, modules: [] } as unknown as HostHandles;
}

const FULL = (procedure: string): unknown => {
  switch (procedure) {
    case "models.endpoints.list":
      return { endpoints: [{ id: "ep", base_url: "https://x.test", api_key: "sk-1" }] };
    case "models.text_models.list":
      return { text_models: [{ id: "m1" }] };
    case "models.image_models.list":
      return { image_models: [] };
    case "settings.get":
      return { settings: settingRows({ default_agent: "default" }) };
    case "agents.list":
      return { agents: [{ id: "default" }] };
    default:
      return undefined;
  }
};

function plan(host: HostHandles, resume = false) {
  return planTarget({ host, workspace_id: "ws-1", resume });
}

describe("进界面之前算这一程的目标：宿主那侧缺什么都只交回一句提示", () => {
  it("助手目录是空的：不抛，交回没有助手的那一句", async () => {
    setLocale("zh");
    const host = hostOf((procedure) =>
      procedure === "agents.list" ? { agents: [] } : FULL(procedure),
    );

    const planned = await plan(host);

    expect(planned.bootError).toBe(t("app.noAgents"));
    expect(planned.target).toEqual({ workspace_id: "ws-1" });
  });

  it("有助手但没选默认的：交回「尚未选择默认助手」", async () => {
    setLocale("zh");
    const host = hostOf((procedure) =>
      procedure === "settings.get"
        ? { settings: settingRows({ default_agent: null }) }
        : FULL(procedure),
    );

    expect((await plan(host)).bootError).toBe(t("app.noDefaultAgent"));
  });

  it("模型目录、助手目录的形状都不对（宿主返回异常结构）：不抛，照旧没有助手", async () => {
    const host = hostOf((procedure) => {
      switch (procedure) {
        case "models.endpoints.list":
        case "models.text_models.list":
        case "models.image_models.list":
          return { nonsense: true };
        case "settings.get":
          return { settings: [] };
        case "agents.list":
          return { agents: "不是数组" };
        default:
          return undefined;
      }
    });

    const planned = await plan(host);

    expect(planned.bootError).toBeTypeOf("string");
    expect(planned.target).toEqual({ workspace_id: "ws-1" });
  });

  it("设置行缺格、类型不符：不抛，缺的那几格按缺省，目标照常算出来", async () => {
    const broken = settingRows({ default_agent: "default" })
      .filter((row) => row.key !== "max_tool_output")
      .map((row) => (row.key === "auto_title" ? { ...row, value: "true" } : row));
    const host = hostOf((procedure) =>
      procedure === "settings.get" ? { settings: broken } : FULL(procedure),
    );

    const planned = await plan(host);

    expect(planned.bootError).toBeUndefined();
    expect(planned.target).toEqual({ agent_id: "default", workspace_id: "ws-1" });
  });

  it("宿主整条查询都答不上来：不抛，交回它的原话", async () => {
    const host = hostOf((procedure) => {
      if (procedure === "settings.get") throw new Error("宿主没有这一条过程");
      return FULL(procedure);
    });

    const planned = await plan(host);

    expect(planned.bootError).toContain("宿主没有这一条过程");
    expect(planned.target).toEqual({ workspace_id: "ws-1" });
  });

  it("默认助手指向一个不存在的定义：交回「尚未选择默认助手」，不抛", async () => {
    setLocale("zh");
    const host = hostOf((procedure) =>
      procedure === "settings.get"
        ? { settings: settingRows({ default_agent: "gone" }) }
        : FULL(procedure),
    );

    const planned = await plan(host);

    expect(planned.bootError).toBe(t("app.noDefaultAgent"));
    expect(planned.target).toEqual({ workspace_id: "ws-1" });
  });

  it("resume 那一格跟着走：要续接就带上，不要就不带", async () => {
    expect((await plan(hostOf(FULL), true)).target).toEqual({
      agent_id: "default",
      workspace_id: "ws-1",
      resume: true,
    });
    expect((await plan(hostOf(FULL), false)).target).toEqual({
      agent_id: "default",
      workspace_id: "ws-1",
    });
  });
});
