type Listener = (text: string) => void;

const listeners = new Set<Listener>();

export function subscribeFatalNotices(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// 没接住的那一下：界面在就摆进通知栏，界面不在就写到 stderr —— 信息不丢，也不把界面带走
export function publishFatalNotice(text: string): void {
  if (listeners.size === 0) {
    process.stderr.write(`\n${text}\n`);
    return;
  }
  for (const listener of [...listeners]) listener(text);
}
