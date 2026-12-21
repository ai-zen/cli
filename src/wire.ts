// 宿主经 tRPC 送来的那一份是按 JSON 算的（tRPC 的 Serialize）：AgentError 这样的类实例只剩 {code, message}，
// 字段本身一模一样，只是类型上少了方法。cli 内部沿用 SDK 的声明类型，差的那一层在收口处用这一个收掉。
export function wireOf<T>(value: unknown): T {
  return value as T;
}
