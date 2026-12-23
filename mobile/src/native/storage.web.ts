/** Browser preview for development only (`expo start --web`): the token stays in memory, so a reload signs out. */
let token: string | null = null;
export const tokenStore = {
  get: async () => token,
  set: async (v: string) => void (token = v),
  clear: async () => void (token = null),
};
export const prefs = {
  get: async (k: string) => localStorage.getItem(`labbio.${k}`),
  set: async (k: string, v: string) => localStorage.setItem(`labbio.${k}`, v),
};
