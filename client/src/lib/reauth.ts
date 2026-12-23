/**
 * "Confirm it's you": when the server refuses a sensitive action with REAUTH_REQUIRED, this link asks the
 * person to confirm (ReauthDialog), then sends the same action again. If they cancel, the action fails with a
 * readable message. Pages need no code of their own.
 */
import type { TRPCLink } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import type { AppRouter } from "../../../server/routers";

type Waiter = (ok: boolean) => void;
let open: ((done: Waiter) => void) | null = null;
let pending: Promise<boolean> | null = null;

/** The dialog registers here; returns an unregister function. */
export function onReauthRequest(fn: (done: Waiter) => void) {
  open = fn;
  return () => { if (open === fn) open = null; };
}

/** Asks once even when several actions are refused together. */
export function requestReauth(): Promise<boolean> {
  if (!open) return Promise.resolve(false);
  pending ??= new Promise<boolean>((resolve) => open!((ok) => { pending = null; resolve(ok); }));
  return pending;
}

export const REAUTH_REQUIRED = "REAUTH_REQUIRED";

export const reauthLink: TRPCLink<AppRouter> = () => ({ next, op }) =>
  observable((observer) => {
    let sub = next(op).subscribe({
      next: (v) => observer.next(v),
      complete: () => observer.complete(),
      error: (err) => {
        if (op.type !== "mutation" || err.message !== REAUTH_REQUIRED) { observer.error(err); return; }
        void requestReauth().then((ok) => {
          if (ok) { sub = next(op).subscribe(observer); return; }
          // pages show it through errMsg, which gives the Arabic text from shared/serverErrors
          err.message = "Confirm it's you to continue";
          observer.error(err);
        });
      },
    });
    return () => sub.unsubscribe();
  });
