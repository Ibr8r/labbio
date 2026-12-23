import { trpc } from "@/lib/trpc";

/** Which sign-in methods this site offers right now (asked from the server, so the wording never names a method that is off). */
export function useSignInMethods() {
  const email = trpc.auth.email.available.useQuery(undefined, { retry: false, staleTime: 60_000 });
  const phone = trpc.auth.phone.available.useQuery(undefined, { retry: false, staleTime: 60_000 });
  return { email: email.data?.enabled === true, sms: phone.data?.enabled === true, loading: email.isLoading || phone.isLoading };
}

type L = (ar: string, en: string) => string;

/** One sentence on how to sign in here, from the methods that are on. */
export function signInMethodsText(L: L, m: { email: boolean; sms: boolean }): string {
  if (m.email && m.sms) return L("ادخل إلى labbio برمز لمرة واحدة يصلك على بريدك الإلكتروني أو موبايلك، دون كلمة مرور.", "Sign in to labbio with a one-time code sent to your email or mobile — no password.");
  if (m.email) return L("ادخل إلى labbio برمز لمرة واحدة يصلك على بريدك الإلكتروني، دون كلمة مرور.", "Sign in to labbio with a one-time code sent to your email — no password.");
  if (m.sms) return L("ادخل إلى labbio برمز لمرة واحدة يصلك على موبايلك، دون كلمة مرور.", "Sign in to labbio with a one-time code sent to your mobile — no password.");
  return L("ادخل إلى labbio من صفحة تسجيل الدخول.", "Sign in to labbio from the sign-in page.");
}
