// Only these public values may reach the browser. Never serialize process.env.
export function publicPlatformConfig(env: NodeJS.ProcessEnv = process.env) {
  // the old Manus sign-in reaches the browser only while it is switched on
  const oldLogin = Boolean(env.MANUS_OAUTH_API_URL) && (env.LABBIO_MANUS_LOGIN ?? "").trim().toLowerCase() !== "off";
  return {
    projectId: oldLogin ? env.MANUS_PROJECT_ID ?? "" : "",
    oauthPortalUrl: oldLogin ? env.MANUS_OAUTH_PORTAL_URL ?? "" : "",
    apiUrl: env.MANUS_API_URL ?? "",
    apiBrowserKey: env.MANUS_API_BROWSER_KEY ?? "",
  };
}

export function publicPlatformScript(env: NodeJS.ProcessEnv = process.env): string {
  const json = JSON.stringify(publicPlatformConfig(env)).replaceAll("<", "\\u003c");
  return `window.__LABBIO_CONFIG__=${json};`;
}
