import { afterEach, describe, expect, it, vi } from "vitest";
import { jwtVerify } from "jose";
import { getSessionCookieOptions } from "./_core/cookies";
import { sdk } from "./_core/sdk";
import { listLLMModels } from "./_core/llm";
import { storageGetSignedUrl, storagePutPrivate } from "./storage";
import { COOKIE_NAME } from "../shared/const";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe("platform runs on its own settings (no outside host)", () => {
  it("does not guess an AI service when AI_API_URL is absent", async () => {
    vi.stubEnv("AI_API_URL", ""); vi.stubEnv("AI_API_KEY", "test-only");
    const request = vi.fn(); vi.stubGlobal("fetch", request);
    await expect(listLLMModels()).rejects.toThrow("AI_API_URL");
    expect(request).not.toHaveBeenCalled();
  });
  it("refuses uploads with a clear message when no file store is set, and calls nothing outside", async () => {
    vi.stubEnv("S3_BUCKET", ""); vi.stubEnv("LOCAL_STORAGE_DIR", "");
    const request = vi.fn(); vi.stubGlobal("fetch", request);
    await expect(storagePutPrivate("invoices/inv.pdf", "x", "application/pdf")).rejects.toThrow("S3_BUCKET or LOCAL_STORAGE_DIR");
    await expect(storageGetSignedUrl("private/x.pdf", 300)).rejects.toThrow("S3_BUCKET or LOCAL_STORAGE_DIR");
    expect(request).not.toHaveBeenCalled();
  });
  it("uses a secure, HttpOnly session cookie", () => {
    expect(COOKIE_NAME).not.toBe("app_session_id");
    expect(getSessionCookieOptions({ protocol: "http", headers: {} } as never)).toMatchObject({ secure: true, httpOnly: true, sameSite: "none" });
  });
  it("binds signed sessions to this app and accepts an empty display name", async () => {
    vi.stubEnv("LABBIO_APP_ID", "app-test");
    vi.stubEnv("SESSION_SECRET", "unit-test-signing-key-never-deployed");
    const token = await sdk.signSession({ openId: "user-test", appId: "app-test", name: "" });
    expect(await sdk.verifySession(token)).toMatchObject({ openId: "user-test" });
    vi.stubEnv("LABBIO_APP_ID", "different-app");
    expect(await sdk.verifySession(token)).toBeNull();
  });
  it("issues sessions that pass a login max-age check", async () => {
    vi.stubEnv("SESSION_SECRET", "unit-test-signing-key-never-deployed");
    const token = await sdk.signSession({ openId: "user-test", appId: "labbio", name: "" });
    const secret = new TextEncoder().encode("unit-test-signing-key-never-deployed");
    await expect(jwtVerify(token, secret, { maxTokenAge: "7d" })).resolves.toBeDefined();
  });
  it("keeps the session audience labbio by default, so nobody is signed out", () => {
    vi.stubEnv("LABBIO_APP_ID", "");
    return import("./_core/env").then(({ ENV }) => expect(ENV.appId).toBe("labbio"));
  });
});
