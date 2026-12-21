import { TRPCClientError } from "@ai-zen/agents-sdk/server-client";

// 宿主那一头抛过来的错：过线之后客户端手上就是一个 TRPCClientError，分类与码挂在 data 上。
export function hostError(
  sentence: string,
  hostCode: string,
  hostCategory: string,
): TRPCClientError<never> {
  const error = new TRPCClientError<never>(sentence);
  Object.assign(error, { data: { hostCode, hostCategory, code: "INTERNAL_SERVER_ERROR" } });
  return error;
}
