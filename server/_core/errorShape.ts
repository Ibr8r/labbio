import type { TRPCError } from "@trpc/server";
import { serverErrorAr } from "../../shared/serverErrors";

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
  // U5: an input that fails validation reads as one sentence naming the first field; the details stay structured
  const issues = validationIssues(error);
  if (issues) {
    // a field rule with one of our own messages (it has Arabic text) is said as it is; otherwise name the first field
    const own = issues.find((i) => serverErrorAr(i.message));
    const message = own ? own.message : `Check the field "${issues[0].field || "input"}": ${issues[0].message}`;
    return { ...shape, message, data: { ...data, issues } } as T;
  }
  return { ...shape, message: unexpected ? INTERNAL_ERROR_MESSAGE : shape.message, data } as T;
}

/** The validation problems of a BAD_REQUEST raised by the input schema (zod), or null for any other error. */
export function validationIssues(error: TRPCError): Array<{ field: string; message: string }> | null {
  const cause = error.cause as { name?: string; issues?: Array<{ path?: Array<string | number>; message?: string }> } | undefined;
  if (error.code !== "BAD_REQUEST" || !cause || cause.name !== "ZodError" || !Array.isArray(cause.issues) || !cause.issues.length) return null;
  return cause.issues.slice(0, 20).map((i) => ({ field: (i.path ?? []).join("."), message: String(i.message ?? "Invalid value").slice(0, 200) }));
}
