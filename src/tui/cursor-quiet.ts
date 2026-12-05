const SHOW_CURSOR = "\u001b[?25h";

export interface WritableStream {
  write(chunk: unknown, ...rest: unknown[]): boolean;
}

export function stripCursorShow(text: string): string {
  return text.includes(SHOW_CURSOR) ? text.split(SHOW_CURSOR).join("") : text;
}

export function quietCursor<T extends WritableStream>(stream: T): T {
  return new Proxy(stream, {
    get(target, property) {
      if (property === "write") {
        return (chunk: unknown, ...rest: unknown[]): boolean =>
          typeof chunk === "string"
            ? target.write(stripCursorShow(chunk), ...rest)
            : target.write(chunk, ...rest);
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function"
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    },
  }) as T;
}
