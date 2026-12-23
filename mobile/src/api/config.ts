const raw = process.env.EXPO_PUBLIC_API_URL ?? "";
export const API_URL = raw.replace(/\/+$/, "");

/** Plain http is for a development server only: never in a build that people install. */
const isLocal = /^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(API_URL);

export const apiUrlProblem: "missing" | "insecure" | null = !/^https?:\/\/[^/]+/.test(API_URL) ? "missing" : API_URL.startsWith("http://") && !isLocal && !__DEV__ ? "insecure" : null;
