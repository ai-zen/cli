import type { HostHandles } from "./server-client/index.js";

export type PluginsListing = Awaited<
  ReturnType<HostHandles["client"]["userPlugins"]["list"]["query"]>
>;

export type PluginRow = PluginsListing["plugins"][number];
