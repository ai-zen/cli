import type { HostHandles } from "./server-client/index.js";

export type PluginsListing = Awaited<ReturnType<HostHandles["api"]["plugins.list"]["query"]>>;

export type PluginRow = PluginsListing["plugins"][number];
