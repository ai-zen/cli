export { Chat } from "./chat.js";
export type { MessageViewMode } from "./messages-view.js";

export const RENDER_OPTIONS = {
  exitOnCtrlC: false,
  alternateScreen: false,
  incrementalRendering: true,
  kittyKeyboard: { mode: "disabled" },
} as const;
