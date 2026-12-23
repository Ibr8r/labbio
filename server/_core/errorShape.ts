import type { TRPCError } from "@trpc/server";

/** Message shown for an unexpected server failure; the details go to the error log (services/monitoring), never to the browser. */
export const INTERNAL_ERROR_MESSAGE = "Something went wrong on our side. Please try again";

type Shape = { message: string; code: number; data: Record<string, unknown> & { stack?: string } };

/**
 * What an API error may show the caller: never the stack trace or file paths, and for an unexpected failure
 * (a database or code error, not one the service raised on purpose) never its internal message.
 */
export function safeErrorShape<T extends Shape>(shape: T, error: TRPCError): T {
  const { stack: _stack, ...data } = shape.data;
  const unexpected = error.code === "INTERNAL_SERVER_ERROR" && error.cause !== undefined && error.cause !== null;
  return { ...shape, message: unexpected ? INTERNAL_ERROR_MESSAGE : shape.message, data } as T;
}
