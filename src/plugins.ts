/**
 * 插件那一对过程（`plugins.list` / `plugins.setEnabled`）的形状：从连线那一份调用口派生。
 *
 * 为什么不手写一份 `{ id, origin, enabled, state, reason? }`：那五个字段是宿主过程表上那一份 schema
 * 的读数（`TRD.md` §6.6 与 §10：名字与形状只写在过程表里）。这一格抄一遍，表上一格改了而这里没改，
 * 编译期一句话都没有，上屏时那一格静默地不见了。`HostHandles["api"]` 是整个仓派生过程的唯一出口，
 * 这里只从它上取这一次调用交回来的那一份。
 *
 * `enabled` 是**愿望**（`plugins.json` 与出厂固定值的合成），`state` 是**本次启动的实际结果**：两格
 * 分开交给界面，不另造第三格「待重启」—— 两格不一致这件事由界面自己判。
 */
import type { HostHandles } from "./server-client/index.js";

/** `plugins.list` 与 `plugins.setEnabled` 交回的那一份：这一台认识的插件 + 状态表那一笔 */
export type PluginsListing = Awaited<ReturnType<HostHandles["api"]["plugins.list"]["query"]>>;

/** 一行插件：`origin` 说出厂还是用户、`enabled` 说愿望、`state` 说本次启动的结果 */
export type PluginRow = PluginsListing["plugins"][number];
