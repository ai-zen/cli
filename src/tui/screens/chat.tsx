import { ConfigWizard } from "../config-wizard/index.js";
import { ChatView } from "./chat/chat-view.js";
import { useChatController } from "./chat/use-chat-controller.js";
import type { ChatScreenProps } from "./chat/types.js";

export type { ChatDeps, ChatExitValue, ChatScreenProps } from "./chat/types.js";

export function Chat(props: ChatScreenProps) {
  const { wizard, chat } = useChatController(props);
  if (wizard !== null) {
    return <ConfigWizard {...wizard} />;
  }
  return <ChatView view={chat} />;
}
