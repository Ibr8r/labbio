import { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import { ForbiddenError } from "@shared/_core/errors";
import { parse as parseCookieHeader } from "cookie";
import type { Request } from "express";
import { SignJWT, jwtVerify } from "jose";
import type { User } from "../../drizzle/schema";
import * as db from "../db";
import { ENV } from "./env";

/**
 * Sessions: a signed cookie (HS256, SESSION_SECRET) that names the user by openId.
 * Accounts are created by the email/phone code sign-in (services/auth); an unknown session never creates one.
 */
const isNonEmptyString = (value: unknown): value is string => typeof value === "string" && value.length > 0;

export type SessionPayload = {
  openId: string;
  appId: string;
  name: string;
  /** the signed-in device (user_sessions row); older cookies have none */
  sid?: string;
};

const SAFE_ERROR_CODE_RE = /^[A-Z0-9_]{1,40}$/;

function getHttpStatus(error: unknown): number | undefined {
  const status = (error as { response?: { status?: unknown } } | null)?.response?.status;
  return typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599
    ? status
    : undefined;
}

/** Extract a whitelisted diagnostic code without logging message, config, tokens, or SQL params. */
export function classifyAuthError(error: unknown): string {
  const httpStatus = getHttpStatus(error);
  if (httpStatus !== undefined) return `HTTP_${httpStatus}`;
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    const candidate = current as { code?: unknown; errno?: unknown; statusCode?: unknown; cause?: unknown };
    if (typeof candidate.code === "string" && SAFE_ERROR_CODE_RE.test(candidate.code)) {
      return candidate.code;
    }
    if (typeof candidate.errno === "number" && Number.isInteger(candidate.errno)) {
      return `ERRNO_${candidate.errno}`;
    }
    if (
      typeof candidate.statusCode === "number" &&
      Number.isInteger(candidate.statusCode) &&
      candidate.statusCode >= 400 &&
      candidate.statusCode <= 599
    ) {
      return `APP_${candidate.statusCode}`;
    }
    current = candidate.cause;
  }
  return "UNKNOWN";
}

export type AuthenticatedUser = User;

export class SDKServer {
  private parseCookies(cookieHeader: string | undefined) {
    if (!cookieHeader) return new Map<string, string>();
    return new Map(Object.entries(parseCookieHeader(cookieHeader)));
  }

  private getSessionSecret() {
    const secret = ENV.cookieSecret;
    if (!secret) throw new Error("SESSION_SECRET is unavailable");
    return new TextEncoder().encode(secret);
  }

  /** A session token for this user's openId. */
  async createSessionToken(openId: string, options: { expiresInMs?: number; name?: string; sid?: string } = {}): Promise<string> {
    return this.signSession({ openId, appId: ENV.appId, name: options.name || "", ...(options.sid ? { sid: options.sid } : {}) }, options);
  }

  async signSession(payload: SessionPayload, options: { expiresInMs?: number } = {}): Promise<string> {
    const issuedAt = Date.now();
    const expiresInMs = options.expiresInMs ?? ONE_YEAR_MS;
    return new SignJWT({ openId: payload.openId, appId: payload.appId, name: payload.name, ...(payload.sid ? { sid: payload.sid } : {}) })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuedAt(Math.floor(issuedAt / 1000))
      .setExpirationTime(Math.floor((issuedAt + expiresInMs) / 1000))
      .sign(this.getSessionSecret());
  }

  async verifySession(cookieValue: string | undefined | null): Promise<{ openId: string; appId: string; name: string } | null> {
    if (!cookieValue) {
      console.warn("[Auth] Missing session cookie");
      return null;
    }
    try {
      const { payload } = await jwtVerify(cookieValue, this.getSessionSecret(), { algorithms: ["HS256"] });
      const { openId, appId, name } = payload as Record<string, unknown>;
      if (!isNonEmptyString(openId) || !isNonEmptyString(appId) || appId !== ENV.appId || typeof name !== "string") {
        console.warn("[Auth] Session payload missing required fields");
        return null;
      }
      return { openId, appId, name };
    } catch (error) {
      console.warn(`[Auth] Session verification failed (${classifyAuthError(error)})`);
      return null;
    }
  }

  async authenticateRequest(req: Request): Promise<AuthenticatedUser> {
    // the session cookie, else an Authorization: Bearer header carrying the same token
    let sessionToken = this.parseCookies(req.headers.cookie).get(COOKIE_NAME);
    if (!sessionToken) {
      const authHeader = req.headers.authorization;
      if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) sessionToken = authHeader.slice(7);
    }
    const session = await this.verifySession(sessionToken);
    if (!session) throw ForbiddenError("Invalid session cookie");
    const user = await db.getUserByOpenId(session.openId);
    // accounts come only from the code sign-in; an unknown session simply signs in again
    if (!user) throw ForbiddenError("Invalid session");
    await db.upsertUser({ openId: user.openId, lastSignedIn: new Date() });
    // teamRole was the old host's team role; nothing grants it any more
    return { ...user, teamRole: null };
  }
}

export const sdk = new SDKServer();
