import { describe, expect, it } from "vitest";
import { AgentNS } from "@ai-zen/agents-core";
import { userDrafts } from "./chat-history.js";

const user = (content: unknown) =>
  ({ role: AgentNS.Role.User, content }) as unknown as AgentNS.Message;
const assistant = (content: unknown) =>
  ({ role: AgentNS.Role.Assistant, content }) as unknown as AgentNS.Message;
const pushed = (content: unknown, kind: "agent" | "tool" | "system") =>
  ({
    role: AgentNS.Role.User,
    content,
    source: { kind, label: "推送方" },
  }) as unknown as AgentNS.Message;

const uploadedImage = (asset_id: string) => ({ type: "asset" as const, asset_id });

describe("userDrafts（↑ 历史 = messages 里的用户消息）", () => {
  it("只取用户消息，且保持发送顺序（最后一条最新）", () => {
    const drafts = userDrafts([
      user("第一条"),
      assistant("回答"),
      user("第二条"),
      assistant("回答二"),
    ]);
    expect(drafts.map((d) => d.text)).toEqual(["第一条", "第二条"]);
    expect(drafts.every((d) => d.asset_ids.length === 0)).toBe(true);
  });

  it("剥掉 CwdTracker 追加的工作目录注记（否则 ↑ 回来带着一坨系统提示）", () => {
    const drafts = userDrafts([
      user(
        "你好\n\n[system-injected: working directory changed — not written by the user]\nCurrent working directory: /tmp/x",
      ),
    ]);
    expect(drafts[0]!.text).toBe("你好");
  });

  it("多段内容：文字段拼回原文", () => {
    const drafts = userDrafts([
      user([
        { type: "text", text: "看这" },
        { type: "text", text: "张图" },
      ]),
    ]);
    expect(drafts[0]!.text).toBe("看这张图");
  });

  it("走素材上传的图：还原成素材 id（按原顺序，不去重），不塞空壳字节", () => {
    const drafts = userDrafts([
      user([
        { type: "text", text: "看这两张" },
        uploadedImage("a-1"),
        uploadedImage("a-2"),
        uploadedImage("a-1"),
      ]),
    ]);
    expect(drafts[0]!.text).toBe("看这两张");
    expect(drafts[0]!.asset_ids).toEqual(["a-1", "a-2", "a-1"]);
  });

  it("file 段与空 id 还原不了：只恢复文本，不塞空壳", () => {
    const drafts = userDrafts([
      user([
        { type: "text", text: "上传过的图" },
        { type: "file", file_id: "file-abc" },
        uploadedImage(""),
      ]),
    ]);
    expect(drafts[0]!.text).toBe("上传过的图");
    expect(drafts[0]!.asset_ids).toEqual([]);
  });

  it("自动推送的消息不算：只留自己发的", () => {
    const own = { ...user("显式标为自己发的"), source: { kind: "user" as const } };
    const drafts = userDrafts([
      user("我发的"),
      pushed("工具推的", "tool"),
      pushed("助手推的", "agent"),
      pushed("系统推的", "system"),
      own,
    ]);
    expect(drafts.map((d) => d.text)).toEqual(["我发的", "显式标为自己发的"]);
  });

  it("没有消息 / 全是助手消息时返回空数组", () => {
    expect(userDrafts([])).toEqual([]);
    expect(userDrafts([assistant("只有回答")])).toEqual([]);
  });
});
