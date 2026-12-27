/**
 * WF-N7: a process-wide counter of data changes. Every tRPC mutation moves it (trpc.ts, success or failure), so a
 * read cached at an earlier value is never served after a change. Background jobs and REST writes do not move it:
 * caches that rely on it also carry a short time limit.
 */
let epoch = 0;
export const dataEpoch = () => epoch;
export const bumpDataEpoch = () => { epoch += 1; };
