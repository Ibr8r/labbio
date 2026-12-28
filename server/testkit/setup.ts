/** MWV: tag coverage records with the running test's name (server/_core/testObserver.ts). Does nothing otherwise. */
import { beforeEach, expect } from "vitest";

if (process.env.MWV_COVERAGE_FILE) {
  beforeEach(() => {
    const st = expect.getState();
    (globalThis as { __mwvTest?: string }).__mwvTest = `${(st.testPath ?? "").split("/").pop()} > ${st.currentTestName ?? ""}`;
  });
}
