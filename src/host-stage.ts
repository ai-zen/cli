import type { HostLaunchStage } from "./server-client/index.js";

export type ProgressStage = Exclude<HostLaunchStage, "connected">;

export const STAGE_TEXT: Record<ProgressStage, string> = {
  resolving: "download.stage.resolving",
  downloading: "download.stage.downloading",
  installing: "download.stage.installing",
  starting: "download.stage.starting",
  migrating: "download.stage.migrating",
};
