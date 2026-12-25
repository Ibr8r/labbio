import { routeError } from "../services/monitoring";
import { TRPCError } from "@trpc/server";
import { partyAccess } from "../services/deals";
import type { OrgCapability } from "../domain/permissions";
import { registerCompanyApi } from "../services/companyApi";
import { TRIGGER_LABEL } from "../../shared/paymentPlan";
import { partyProfileIs } from "../services/partyProfile";
import { canSeeOrgLogo, canSeeUserAvatar, providerImageKeyFor } from "../services/profileImages";
import crypto from "node:crypto";
import type { Express, Request, Response } from "express";
import multer from "multer";
import { and, eq, inArray } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { ENV } from "../_core/env";
import { sdk } from "../_core/sdk";
import { accountHeader, loadActor, audit, db, isDup, isStaffFor, newId, orgMembership, getSettings, type Actor } from "../services/core";
import { storageGetSignedUrl, storagePutPrivate } from "../storage";
import { staffCan } from "../domain/permissions";
import { containsIdentityLeak, filterContactInfo, sealedBidsOpen } from "../domain/privacy";
import { matchProviders, providerRequestAccess } from "../services/requests";
import { assertTenderViewer, tenderFor, tenderHidesPrice } from "../services/tenderCore";
import { isMandatory } from "../services/email/categories";
import { verifyUnsubscribe } from "../services/email/links";
import { setEmailCategory } from "../services/email/prefs";
import { buildContractPdf, buildInvoicePdf, buildQuotationPdf, buildReceiptPdf } from "../pdf/documents";
import { buildTenderReportPdf, buildTenderReportXlsx } from "../pdf/tenderReport";
import { tenderReportData } from "../services/tender";
import { afterVerificationUpload } from "../services/verification";
import { uploadsLocked } from "../../shared/verificationLock";
import { scanUpload, type ScanResult } from "../services/fileScan";
import { sitemapServicePaths } from "../services/servicePages";
import { sitemapProviderPaths } from "../services/providerPages";

/* ------------------------------------------------------------------ uploads */

const MAX_FILE = 10 * 1024 * 1024;
const MAX_FILES = 5;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE, files: MAX_FILES, fields: 20 } });

type Kind = { mime: string; ext: string; family: "pdf" | "image" | "ooxml" | "zip" | "text" };
const PDF: Kind = { mime: "application/pdf", ext: "pdf", family: "pdf" };
const PNG: Kind = { mime: "image/png", ext: "png", family: "image" };
const JPG: Kind = { mime: "image/jpeg", ext: "jpg", family: "image" };
const WEBP: Kind = { mime: "image/webp", ext: "webp", family: "image" };

function startsWith(buf: Buffer, bytes: number[], at = 0) {
  if (buf.length < at + bytes.length) return false;
  return bytes.every((b, i) => buf[at + i] === b);
}

/** Magic-byte sniffing. The declared MIME type and file name are never trusted. SVG/HTML/scripts are rejected. */
export function sniffFile(buf: Buffer, originalName: string): { kind: Kind; warning?: string } | { error: string } {
  if (!buf.length) return { error: "Empty file" };
  if (buf.length > MAX_FILE) return { error: "File is too large (max 10 MB)" };
  if (startsWith(buf, [0x25, 0x50, 0x44, 0x46])) return { kind: PDF };
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { kind: PNG };
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return { kind: JPG };
  if (startsWith(buf, [0x52, 0x49, 0x46, 0x46]) && buf.subarray(8, 12).toString("ascii") === "WEBP") return { kind: WEBP };
  const ext = (originalName.split(".").pop() ?? "").toLowerCase();
  if (startsWith(buf, [0x50, 0x4b, 0x03, 0x04])) {
    const asText = buf.toString("latin1");
    if (asText.includes("[Content_Types].xml")) {
      if (ext === "docx") return { kind: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ext: "docx", family: "ooxml" } };
      if (ext === "xlsx") return { kind: { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ext: "xlsx", family: "ooxml" } };
      if (ext === "pptx") return { kind: { mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", ext: "pptx", family: "ooxml" } };
      return { error: "Office document extension does not match its contents (docx, xlsx or pptx expected)" };
    }
    if (ext === "zip") return { kind: { mime: "application/zip", ext: "zip", family: "zip" } };
    return { error: "Zip archive with an unsupported extension" };
  }
  if ((ext === "csv" || ext === "txt") && !buf.includes(0) && buf.length < MAX_FILE) {
    const txt = buf.toString("utf8");
    if (/\uFFFD/.test(txt)) return { error: "Text file is not valid UTF-8" };
    return { kind: { mime: ext === "csv" ? "text/csv" : "text/plain", ext, family: "text" }, warning: "Text files are stored unopened and are never rendered in the browser." };
  }
  return { error: "Unsupported file type. Allowed: PDF, PNG, JPG, WEBP, DOCX, XLSX, PPTX, ZIP, CSV, TXT" };
}

const safeName = (name: string) => name.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, "_").replace(/\s+/g, " ").trim().slice(0, 120) || "file";
const sha256 = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

async function reqActor(req: Request): Promise<Actor | null> {
  try {
    const user = await sdk.authenticateRequest(req);
    if (!user || user.status !== "active") return null;
    if (!(await (await import("../services/auth/sessions")).sessionAllowed(req, user)).ok) return null;
    return await loadActor(user, accountHeader(req as never));
  } catch {
    return null;
  }
}

const deny = (res: Response, code = 401) => res.status(code).json({ error: code === 401 ? "Authentication required" : code === 404 ? "Not found" : "You do not have permission to access this file" });
const notFoundRes = (res: Response) => res.status(404).json({ error: "Not found" });

export function hasValidCronSecret(req: Request): boolean {
  const configured = ENV.cronSecret;
  const supplied = req.get("x-labbio-cron-secret") ?? "";
  if (!configured || !supplied) return false;
  const expectedBytes = Buffer.from(configured, "utf8");
  const suppliedBytes = Buffer.from(supplied, "utf8");
  return expectedBytes.length === suppliedBytes.length && crypto.timingSafeEqual(expectedBytes, suppliedBytes);
}

/* ---------------------------------------------------------------- authorization */

type Att = typeof s.attachments.$inferSelect;

async function isBuyerOf(a: Actor, buyerUserId: number, buyerOrgId: string | null) {
  if (buyerUserId === a.user.id) return true;
  return Boolean(buyerOrgId && orgMembership(a, buyerOrgId));
}
async function isProviderOf(a: Actor, providerUserId: number, providerOrgId: string | null) {
  if (providerUserId === a.user.id) return true;
  return Boolean(providerOrgId && orgMembership(a, providerOrgId));
}
/**
 * The same party rule the pages use (partyAccess in deals): the owner, or a company member whose role has the capability.
 * "deny" for a company member without it (403), "none" for anyone outside the deal (404, nothing is confirmed).
 */
function dealAccess(a: Actor, x: { buyerUserId: number; buyerOrgId: string | null; providerUserId: number; providerOrgId?: string | null }, cap: OrgCapability): "ok" | "deny" | "none" {
  try { partyAccess(a, x, "either", cap); return "ok"; } catch (e) {
    return e instanceof TRPCError && e.code === "FORBIDDEN" ? "deny" : "none";
  }
}
function sendDealDenied(res: Response, v: "deny" | "none") { return v === "deny" ? deny(res, 403) : deny(res, 404); }

async function isConversationMember(a: Actor, conversationId: string) {
  const m = await db().select({ id: s.conversationMembers.id }).from(s.conversationMembers).where(and(eq(s.conversationMembers.conversationId, conversationId), eq(s.conversationMembers.userId, a.user.id))).limit(1);
  return m.length > 0;
}

async function canReadAttachment(a: Actor, att: Att): Promise<"ok" | "owner" | "denied"> {
  if (att.ownerUserId === a.user.id) return "owner";
  if (att.context === "verification") return a.staff && (a.platformAdmin || staffCan(a.roles.map((r) => r.role), "verification.review")) ? "ok" : "denied";
  if (att.context === "dispute") {
    if (isStaffFor(a, "disputes.manage")) return "ok";
    if (!att.disputeId) return "denied";
    const d = await db().select().from(s.disputes).where(eq(s.disputes.id, att.disputeId)).limit(1);
    return d[0] && (d[0].openedByUserId === a.user.id || d[0].againstUserId === a.user.id) ? "ok" : "denied";
  }
  if (att.context === "message" && att.messageId) {
    const m = await db().select().from(s.messages).where(eq(s.messages.id, att.messageId)).limit(1);
    if (!m[0]) return "denied";
    // staff read private messages only to moderate them (capability-gated and audited on download)
    return (await isConversationMember(a, m[0].conversationId)) || isStaffFor(a, "moderation.manage") ? "ok" : "denied";
  }
  if (att.context === "request" && att.requestId) {
    const r = await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, att.requestId)).limit(1);
    if (!r[0]) return "denied";
    if (await isBuyerOf(a, r[0].buyerUserId, r[0].buyerOrgId)) return "ok";
    // tender qualification documents and bid bond copies: the provider who uploaded them and the company only
    if (att.visibility === "buyer_only") return "denied";
    if (a.staff) return "denied"; // staff have no implicit access to commercial documents
    const q = await db().select({ id: s.quotations.id }).from(s.quotations).where(and(eq(s.quotations.requestId, r[0].id), eq(s.quotations.providerUserId, a.user.id))).limit(1);
    if (q.length) return "ok";
    if (!a.provider) return "denied";
    const inv = await db().select({ id: s.requestInvitations.id }).from(s.requestInvitations).where(and(eq(s.requestInvitations.requestId, r[0].id), eq(s.requestInvitations.providerUserId, a.user.id))).limit(1);
    if (inv.length) return "ok";
    if (r[0].status === "published") {
      const matches = await matchProviders(db(), r[0]);
      if (matches.some((m) => m.userId === a.user.id)) return "ok";
    }
    return "denied";
  }
  if (att.context === "quotation" && att.quotationId) {
    const q = await db().select().from(s.quotations).where(eq(s.quotations.id, att.quotationId)).limit(1);
    if (!q[0]) return "denied";
    if (q[0].providerUserId === a.user.id) return "ok";
    if (q[0].status === "draft") return "denied";
    const r = await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, q[0].requestId)).limit(1);
    if (!r[0] || !(await isBuyerOf(a, r[0].buyerUserId, r[0].buyerOrgId))) return "denied";
    if (!sealedBidsOpen(r[0])) return "denied";
    // tender offers: only the committee (or declared viewers) read them
    try { await assertTenderViewer(db(), a, r[0]); } catch { return "denied"; }
    return "ok";
  }
  if (att.context === "delivery" && att.projectId) {
    // a draft (not yet attached to a milestone or warranty claim) is the uploader's alone
    if (!att.milestoneId && !att.warrantyClaimId && att.ownerUserId !== a.user.id) return "denied";
    const p = await db().select().from(s.projects).where(eq(s.projects.id, att.projectId)).limit(1);
    if (!p[0]) return "denied";
    return (await isBuyerOf(a, p[0].buyerUserId, p[0].buyerOrgId)) || (await isProviderOf(a, p[0].providerUserId, p[0].providerOrgId)) ? "ok" : "denied";
  }
  if (att.context === "delivery" && att.requestId) {
    const p = await db().select().from(s.projects).where(eq(s.projects.requestId, att.requestId)).limit(1);
    if (!p[0]) return "denied";
    return (await isBuyerOf(a, p[0].buyerUserId, p[0].buyerOrgId)) || (await isProviderOf(a, p[0].providerUserId, p[0].providerOrgId)) ? "ok" : "denied";
  }
  return "denied";
}

/* ---------------------------------------------------------------- handlers */

const LOGO_MIMES = ["image/png", "image/jpeg", "image/webp"];
async function uploadOrgLogo(req: Request, res: Response, actor: Actor, files: Express.Multer.File[]) {
  const orgId = String(req.body?.orgId ?? "").slice(0, 26);
  const m = orgId ? orgMembership(actor, orgId) : undefined;
  if (!m || !["owner", "manager"].includes(m.role)) return deny(res, 404);
  if (files.length !== 1) return res.status(400).json({ error: "Upload one image" });
  const f = files[0];
  const sniff = sniffFile(f.buffer, f.originalname);
  if ("error" in sniff || !LOGO_MIMES.includes(sniff.kind.mime)) return res.status(400).json({ error: "Logo must be a PNG, JPEG or WebP image" });
  if (f.buffer.length > 2 * 1024 * 1024) return res.status(400).json({ error: "Logo must be 2 MB or smaller" });
  const stored = await storagePutPrivate(`logo/${orgId}/${newId()}.${sniff.kind.ext}`, f.buffer, sniff.kind.mime);
  await db().update(s.organizations).set({ logoKey: stored.key }).where(eq(s.organizations.id, orgId));
  await audit(db(), { actorUserId: actor.user.id, actorRole: "user", action: "org.logo", entityType: "organization", entityId: orgId, after: { mime: sniff.kind.mime, size: f.buffer.length } });
  return res.json({ files: [{ id: orgId, name: "logo", mime: sniff.kind.mime, size: f.buffer.length }] });
}

async function uploadUserAvatar(res: Response, actor: Actor, files: Express.Multer.File[]) {
  if (files.length !== 1) return res.status(400).json({ error: "Upload one image" });
  const f = files[0];
  const sniff = sniffFile(f.buffer, f.originalname);
  if ("error" in sniff || !LOGO_MIMES.includes(sniff.kind.mime)) return res.status(400).json({ error: "The photo must be a PNG, JPEG or WebP image" });
  if (f.buffer.length > 2 * 1024 * 1024) return res.status(400).json({ error: "The photo must be 2 MB or smaller" });
  const stored = await storagePutPrivate(`avatar/${actor.user.id}/${newId()}.${sniff.kind.ext}`, f.buffer, sniff.kind.mime);
  await db().update(s.users).set({ avatarKey: stored.key }).where(eq(s.users.id, actor.user.id));
  await audit(db(), { actorUserId: actor.user.id, actorRole: "user", action: "user.avatar", entityType: "user", entityId: String(actor.user.id), after: { mime: sniff.kind.mime, size: f.buffer.length } });
  return res.json({ files: [{ id: String(actor.user.id), name: "avatar", mime: sniff.kind.mime, size: f.buffer.length }] });
}

/** «سوق الحارة»: one listing photo (images only), kept under the uploader's prefix until a listing names it. */
async function uploadHoodPhoto(res: Response, actor: Actor, files: Express.Multer.File[]) {
  if (files.length > 4) return res.status(400).json({ error: "Upload up to 4 photos" });
  const out: Array<{ id: string; name: string; mime: string; size: number }> = [];
  for (const f of files) {
    const sniff = sniffFile(f.buffer, f.originalname);
    if ("error" in sniff || !LOGO_MIMES.includes(sniff.kind.mime)) return res.status(400).json({ error: "The photo must be a PNG, JPEG or WebP image" });
    if (f.buffer.length > 5 * 1024 * 1024) return res.status(400).json({ error: "Each photo must be 5 MB or smaller" });
  }
  for (const f of files) {
    const sniff = sniffFile(f.buffer, f.originalname) as { kind: Kind };
    const stored = await storagePutPrivate(`hood/${actor.user.id}/${newId()}.${sniff.kind.ext}`, f.buffer, sniff.kind.mime);
    out.push({ id: stored.key, name: "photo", mime: sniff.kind.mime, size: f.buffer.length });
  }
  await audit(db(), { actorUserId: actor.user.id, actorRole: "user", action: "hood.photo.upload", entityType: "user", entityId: String(actor.user.id), after: { count: files.length } });
  return res.json({ files: out });
}

async function uploadProviderLogo(res: Response, actor: Actor, files: Express.Multer.File[]) {
  const p = actor.serviceProvider;
  if (!p || p.orgId) return deny(res, 404);
  if (files.length !== 1) return res.status(400).json({ error: "Upload one image" });
  const f = files[0];
  const sniff = sniffFile(f.buffer, f.originalname);
  if ("error" in sniff || !LOGO_MIMES.includes(sniff.kind.mime)) return res.status(400).json({ error: "Logo must be a PNG, JPEG or WebP image" });
  if (f.buffer.length > 2 * 1024 * 1024) return res.status(400).json({ error: "Logo must be 2 MB or smaller" });
  const stored = await storagePutPrivate(`provider-logo/${p.id}/${newId()}.${sniff.kind.ext}`, f.buffer, sniff.kind.mime);
  await db().update(s.providerProfiles).set({ logoKey: stored.key }).where(eq(s.providerProfiles.id, p.id));
  await audit(db(), { actorUserId: actor.user.id, actorRole: "provider", action: "provider.logo", entityType: "provider_profile", entityId: p.id, after: { mime: sniff.kind.mime, size: f.buffer.length } });
  return res.json({ files: [{ id: p.id, name: "logo", mime: sniff.kind.mime, size: f.buffer.length }] });
}

/** Browser recordings: WebM/Ogg (Opus), MP4/M4A (Safari) or WAV, checked by their first bytes. */
export function sniffAudio(b: Buffer): string | null {
  if (b.length < 12) return null;
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "audio/webm";
  if (b.subarray(0, 4).toString("latin1") === "OggS") return "audio/ogg";
  if (b.subarray(4, 8).toString("latin1") === "ftyp") return "audio/mp4";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WAVE") return "audio/wav";
  return null;
}
const transcribeBuckets = new Map<number, { n: number; reset: number }>();

export function registerAppRoutes(app: Express) {
  // maintenance (read-only) mode: uploads, unsubscribes and scheduled jobs wait too (tRPC has its own guard)
  app.use("/api", async (req, res, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method) || /^\/(trpc|dev|oauth)\b/.test(req.path) || req.path === "/intake/transcribe") return next();
    const { writeAllowed, READ_ONLY_ERROR } = await import("../services/readOnly");
    if (await writeAllowed(null)) return next();
    res.setHeader("Retry-After", "300");
    if (req.accepts(["json", "html"]) === "html") return res.status(503).type("text/plain; charset=utf-8").send("الموقع في وضع الصيانة ولا يمكن حفظ التغيير الآن. حاول لاحقاً.\nThe site is under maintenance: the change cannot be saved now. Please try again later.");
    return res.status(503).json({ error: READ_ONLY_ERROR });
  });
  // «ربط الأنظمة»: read-only company API with company keys (services/companyApi)
  registerCompanyApi(app);
  /**
   * Smart request voice note → text. Signed-in people only, only when a transcription service is configured, and only
   * with the person's consent (sent by the client when they press "convert to text"). The audio is sent to the
   * transcription service in memory and is not stored by LabiBid.
   */
  app.post("/api/intake/transcribe", (req, res) => {
    multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 4 } }).single("audio")(req, res, async (err) => {
      if (err) return res.status(400).json({ error: err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE" ? "Recording exceeds 8 MB" : "Upload failed" });
      try {
        const actor = await reqActor(req);
        if (!actor) return deny(res);
        const { capabilities } = await import("../services/intake");
        if (!capabilities().transcription) return res.status(503).json({ error: "Voice transcription is not configured", code: "NOT_CONFIGURED" });
        if (String(req.body?.consent ?? "") !== "yes") return res.status(400).json({ error: "Consent is required to send the recording for transcription" });
        const now = Date.now();
        const b = transcribeBuckets.get(actor.user.id);
        if (!b || b.reset < now) transcribeBuckets.set(actor.user.id, { n: 1, reset: now + 3600_000 });
        else if (++b.n > 30) return res.status(429).json({ error: "Too many recordings, try again later" });
        const f = req.file;
        const mime = f ? sniffAudio(f.buffer) : null;
        if (!f || !mime) return res.status(400).json({ error: "Unsupported recording format" });
        const lang = String(req.body?.locale ?? "") === "en" ? "en" : "ar";
        const { transcribeAudio } = await import("../_core/voiceTranscription");
        const r = await transcribeAudio({ audio: { buffer: f.buffer, mime }, language: lang });
        if ("error" in r) {
          console.warn("[transcribe] failed:", r.code);
          return res.status(502).json({ error: "Transcription failed. You can type your request instead.", code: r.code });
        }
        return res.json({ text: r.text.trim(), language: r.language });
      } catch (e) {
        console.error("[transcribe] error", (e as Error).message); void routeError(req, e, "transcribe");
        return res.status(500).json({ error: "Transcription failed" });
      }
    });
  });

  /** A company's logo: its members, platform staff, and the other party once there is an award (identity stays hidden before award). */
  app.get("/api/orgs/:id/logo", async (req, res) => {
    try {
      const actor = await reqActor(req);
      if (!actor) return deny(res);
      const id = String(req.params.id).slice(0, 26);
      if (!(await canSeeOrgLogo(actor, id))) return deny(res, 404);
      const o = (await db().select({ logoKey: s.organizations.logoKey }).from(s.organizations).where(eq(s.organizations.id, id)).limit(1))[0];
      if (!o?.logoKey) return notFoundRes(res);
      res.setHeader("Cache-Control", "private, max-age=60").setHeader("X-Content-Type-Options", "nosniff");
      return res.redirect(302, await storageGetSignedUrl(o.logoKey, 300));
    } catch (e) {
      console.error("[logo] failed", (e as Error).message); void routeError(req, e, "logo");
      return res.status(500).json({ error: "Download failed" });
    }
  });

  /** A person's photo ("me" = the signed-in person): themselves, staff, and the other party once there is an award. */
  app.get("/api/users/:id/avatar", async (req, res) => {
    try {
      const actor = await reqActor(req);
      if (!actor) return deny(res);
      const raw = String(req.params.id);
      const id = raw === "me" ? actor.user.id : Number(raw);
      if (!Number.isInteger(id) || id <= 0) return notFoundRes(res);
      if (!(await canSeeUserAvatar(actor, id))) return deny(res, 404);
      const u = (await db().select({ avatarKey: s.users.avatarKey }).from(s.users).where(eq(s.users.id, id)).limit(1))[0];
      if (!u?.avatarKey) return notFoundRes(res);
      res.setHeader("Cache-Control", "private, max-age=60").setHeader("X-Content-Type-Options", "nosniff");
      return res.redirect(302, await storageGetSignedUrl(u.avatarKey, 300));
    } catch (e) {
      console.error("[avatar] failed", (e as Error).message); void routeError(req, e, "avatar");
      return res.status(500).json({ error: "Download failed" });
    }
  });

  /** «سوق الحارة» listing photos: any signed-in user while the listing is up; its owner and moderators always. */
  app.get("/api/hood-photos/:id/:idx", async (req, res) => {
    try {
      const actor = await reqActor(req);
      if (!actor) return deny(res);
      const l = (await db().select().from(s.hoodListings).where(eq(s.hoodListings.id, String(req.params.id).slice(0, 26))).limit(1))[0];
      const key = l?.photoKeys?.[Number(req.params.idx)];
      if (!l || !key) return notFoundRes(res);
      const live = ["active", "reserved"].includes(l.status) && l.expiresAt > new Date();
      if (!live && l.userId !== actor.user.id && !isStaffFor(actor, "moderation.manage")) return deny(res, 404);
      res.setHeader("Cache-Control", "private, max-age=60").setHeader("X-Content-Type-Options", "nosniff");
      return res.redirect(302, await storageGetSignedUrl(key, 300));
    } catch (e) {
      console.error("[hood-photo] failed", (e as Error).message); void routeError(req, e, "hood-photo");
      return res.status(500).json({ error: "Download failed" });
    }
  });

  /** The person removes their own photo (the stored file is kept, as for every other upload; only the link is cleared). */
  app.delete("/api/users/me/avatar", async (req, res) => {
    try {
      const actor = await reqActor(req);
      if (!actor) return deny(res);
      await db().update(s.users).set({ avatarKey: null }).where(eq(s.users.id, actor.user.id));
      await audit(db(), { actorUserId: actor.user.id, actorRole: "user", action: "user.avatar.removed", entityType: "user", entityId: String(actor.user.id) });
      return res.json({ ok: true });
    } catch (e) {
      console.error("[avatar] remove failed", (e as Error).message); void routeError(req, e, "avatar");
      return res.status(500).json({ error: "Remove failed" });
    }
  });

  /** A provider / merchant profile's image: public with its published page; else its own people, staff, and a client after award. */
  app.get("/api/providers/:id/image", async (req, res) => {
    try {
      const actor = await reqActor(req).catch(() => null);
      const key = await providerImageKeyFor(actor ?? null, String(req.params.id).slice(0, 26));
      if (!key) return notFoundRes(res);
      res.setHeader("Cache-Control", "private, max-age=60").setHeader("X-Content-Type-Options", "nosniff");
      return res.redirect(302, await storageGetSignedUrl(key, 300));
    } catch (e) {
      console.error("[provider image] failed", (e as Error).message); void routeError(req, e, "provider-image");
      return res.status(500).json({ error: "Download failed" });
    }
  });

  /** An independent provider removes its own logo (a company profile manages its company logo instead). */
  app.delete("/api/providers/mine/logo", async (req, res) => {
    try {
      const actor = await reqActor(req);
      if (!actor) return deny(res);
      const p = actor.serviceProvider;
      if (!p || p.orgId) return deny(res, 404);
      await db().update(s.providerProfiles).set({ logoKey: null }).where(eq(s.providerProfiles.id, p.id));
      await audit(db(), { actorUserId: actor.user.id, actorRole: "provider", action: "provider.logo.removed", entityType: "provider_profile", entityId: p.id });
      return res.json({ ok: true });
    } catch (e) {
      console.error("[provider logo] remove failed", (e as Error).message); void routeError(req, e, "provider-logo");
      return res.status(500).json({ error: "Remove failed" });
    }
  });

  app.post("/api/files", (req, res) => {
    upload.array("files", MAX_FILES)(req, res, async (err) => {
      if (err) {
        const code = err instanceof multer.MulterError ? 400 : 500;
        return res.status(code).json({ error: err instanceof multer.MulterError ? (err.code === "LIMIT_FILE_SIZE" ? "File exceeds the 10 MB limit" : err.message) : "Upload failed" });
      }
      try {
        const actor = await reqActor(req);
        if (!actor) return deny(res);
        const files = (req.files as Express.Multer.File[] | undefined) ?? [];
        if (!files.length) return res.status(400).json({ error: "No files" });
        const context = String((req.body?.context ?? "message")) as Att["context"];
        // "delivery": proof for a milestone or a warranty claim, linked to one project (never request-wide); either party of the project
        // "logo" is a company logo (owner/manager, images only), stored on the organization, not as an attachment
        if ((context as string) === "logo") return await uploadOrgLogo(req, res, actor, files);
        // "avatar" is the person's own photo (images only), stored on the user, not as an attachment
        if ((context as string) === "avatar") return await uploadUserAvatar(res, actor, files);
        // "provider_logo" is an independent provider's own logo, stored on its profile
        if ((context as string) === "provider_logo") return await uploadProviderLogo(res, actor, files);
        // "hood_photo" is a «سوق الحارة» listing photo, kept under the uploader's own prefix
        if ((context as string) === "hood_photo") return await uploadHoodPhoto(res, actor, files);
        // "tender": a provider's qualification document or bid bond copy, stored on the tender request and readable by the company only
        const tenderUpload = (context as string) === "tender";
        const allowed: Att["context"][] = ["request", "quotation", "message", "verification", "dispute", "portfolio", "delivery"];
        if (!tenderUpload && !allowed.includes(context)) return res.status(400).json({ error: "Invalid context" });
        const bodyId = (k: string) => String(req.body?.[k] ?? "").slice(0, 26) || null;
        // Link ids are never copied from the request body as-is: each one is the id of a row the actor was just authorized for,
        // and every id that does not belong to the context stays null (otherwise any user could attach a file to someone else's request).
        const ids: { requestId: string | null; quotationId: string | null; conversationId: string | null; disputeId: string | null; projectId: string | null } = { requestId: null, quotationId: null, conversationId: null, disputeId: null, projectId: null };
        if (context === "delivery") {
          const projectId = bodyId("projectId");
          if (!projectId) return res.status(400).json({ error: "projectId required" });
          const p = (await db().select().from(s.projects).where(eq(s.projects.id, projectId)).limit(1))[0];
          if (!p || !((await isBuyerOf(actor, p.buyerUserId, p.buyerOrgId)) || (await isProviderOf(actor, p.providerUserId, p.providerOrgId)))) return deny(res, 404);
          if (!["scheduled", "in_progress", "awaiting_acceptance", "completed"].includes(p.status)) return res.status(400).json({ error: "Files can be added once the work is scheduled" });
          ids.projectId = p.id;
        }
        if (context === "request") {
          const requestId = bodyId("requestId");
          if (!requestId) return res.status(400).json({ error: "requestId required" });
          const r = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, requestId)).limit(1))[0];
          if (!r || !(await isBuyerOf(actor, r.buyerUserId, r.buyerOrgId))) return deny(res, 404);
          ids.requestId = r.id;
        }
        if (tenderUpload) {
          const requestId = bodyId("requestId");
          if (!requestId || !actor.provider) return deny(res, 404);
          const r = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, requestId)).limit(1))[0];
          if (!r || r.status !== "published" || !(await tenderFor(db(), r.id))) return deny(res, 404);
          const access = await providerRequestAccess(db(), actor, r);
          if (!access.canSee || access.previewOnly) return deny(res, 404);
          ids.requestId = r.id;
        }
        if (context === "quotation") {
          const quotationId = bodyId("quotationId");
          if (!quotationId) return res.status(400).json({ error: "quotationId required" });
          const q = (await db().select().from(s.quotations).where(eq(s.quotations.id, quotationId)).limit(1))[0];
          if (!q || q.providerUserId !== actor.user.id) return deny(res, 404);
          if (q.status !== "draft") return res.status(400).json({ error: "Attachments can only be added while the offer is a draft" });
          ids.quotationId = q.id;
          ids.requestId = q.requestId;
        }
        if (context === "message") {
          // Message attachments are uploaded as drafts into a conversation the actor belongs to; they are linked
          // to a message only by messaging.send (which also applies the pre-award file-name contact filter).
          const conversationId = bodyId("conversationId");
          if (!conversationId || !(await isConversationMember(actor, conversationId))) return deny(res, 404);
          ids.conversationId = conversationId;
        }
        if (context === "dispute") {
          const disputeId = bodyId("disputeId");
          if (!disputeId) return res.status(400).json({ error: "disputeId required" });
          const d = (await db().select().from(s.disputes).where(eq(s.disputes.id, disputeId)).limit(1))[0];
          if (!d || (d.openedByUserId !== actor.user.id && d.againstUserId !== actor.user.id)) return deny(res, 404);
          ids.disputeId = d.id;
          ids.requestId = d.requestId ?? null;
        }
        // company verification documents: an owner or manager of the named organization (buyer company, provider company or supplier)
        const verifOrgId = context === "verification" ? bodyId("orgId") : null;
        if (verifOrgId) {
          const m = orgMembership(actor, verifOrgId);
          if (!m || !["owner", "manager"].includes(m.role)) return deny(res, 404);
        }
        if (context === "verification" && !actor.provider && !verifOrgId) return res.status(400).json({ error: "Create a provider profile first" });
        if (context === "verification") {
          // verification once: an account opened from a company is verified through it, and a verified account's
          // documents are locked until the renewal window (or until staff ask for more, which ends "verified")
          const targetOrgId = verifOrgId ?? actor.provider?.orgId ?? null;
          const org = targetOrgId ? (await db().select().from(s.organizations).where(eq(s.organizations.id, targetOrgId)).limit(1))[0] : undefined;
          if (org?.sourceOrgId) return res.status(400).json({ error: "This account is verified through your company account. Upload documents there" });
          const locked = org ? uploadsLocked(org.verificationStatus, org.licenseExpiresAt) : actor.provider ? uploadsLocked(actor.provider.verificationStatus, actor.provider.verificationExpiresAt) : false;
          if (locked) return res.status(400).json({ error: "Your account is already verified. Documents open again near the licence expiry or when the platform asks for more information" });
        }
        if (context === "portfolio" && !actor.provider) return res.status(400).json({ error: "Create a provider profile first" });

        const DOC_TYPES = ["trade_license", "identity", "insurance", "certification", "other"] as const;
        const docType = String(req.body?.docType ?? "other") as (typeof DOC_TYPES)[number];
        if (context === "verification" && !DOC_TYPES.includes(docType)) return res.status(400).json({ error: "Invalid document type" });

        // Validate every file before storing any, so a rejected file in a batch leaves no orphaned objects in storage.
        const checked: Array<{ f: Express.Multer.File; kind: Kind; warning?: string; scan: ScanResult }> = [];
        for (const f of files) {
          const sniff = sniffFile(f.buffer, f.originalname);
          if ("error" in sniff) return res.status(400).json({ error: `${safeName(f.originalname)}: ${sniff.error}` });
          // a file that runs code (PDF scripts, macros, programs in an archive) or that the antivirus flags is never stored
          const scan = await scanUpload(f.buffer, sniff.kind.family);
          if (scan.status === "rejected") return res.status(400).json({ error: `${safeName(f.originalname)}: The file was refused by the security check (${scan.note})` });
          checked.push({ f, kind: sniff.kind, warning: sniff.warning, scan });
        }

        const out: Array<{ id: string; name: string; mime: string; size: number; warning?: string }> = [];
        for (const { f, kind, warning, scan } of checked) {
          const keyBase = `att/${new Date().getUTCFullYear()}/${newId()}`;
          const stored = await storagePutPrivate(`${keyBase}.${kind.ext}`, f.buffer, kind.mime);
          const id = newId();
          let display = safeName(f.originalname);
          let extraWarning: string | undefined;
          if (context === "request" && filterContactInfo(display).blocked) {
            display = `request-file-${id.slice(-6)}.${kind.ext}`;
            extraWarning = "File name was anonymized to protect contact details.";
          } else if (context === "quotation") {
            const identityLeak = actor.provider
              ? containsIdentityLeak(display, { displayName: actor.provider.displayName, legalName: actor.provider.legalName, email: actor.user.email })
              : false;
            if (filterContactInfo(display).blocked || identityLeak) {
              display = `offer-file-${id.slice(-6)}.${kind.ext}`;
              extraWarning = "File name was anonymized to protect provider anonymity before award.";
            }
          }
          if (context === "verification") {
            const forOrgOnly = Boolean(verifOrgId && actor.provider?.orgId !== verifOrgId);
            await db().insert(s.verificationDocuments).values({ id, ownerUserId: actor.user.id, providerProfileId: forOrgOnly ? null : actor.provider?.id ?? null, orgId: verifOrgId ?? actor.provider?.orgId ?? null, type: docType, storageKey: stored.key, displayName: `document-${id.slice(-6)}.${kind.ext}`, mime: kind.mime, size: f.buffer.length, sha256: sha256(f.buffer), status: "pending", scanStatus: scan.status === "rejected" ? "quarantined" : scan.status, scanNote: scan.note });
            // back to review and onto the reviewers' queue, whichever account (provider, company, merchant) uploaded it
            await afterVerificationUpload(db(), { providerId: forOrgOnly ? null : actor.provider?.id ?? null, orgId: verifOrgId ?? actor.provider?.orgId ?? null });
            await audit(db(), { actorUserId: actor.user.id, actorRole: "provider", action: "verification.upload", entityType: "verification_document", entityId: id, after: { mime: kind.mime, size: f.buffer.length } });
          } else {
            try {
              await db().insert(s.attachments).values({ id, ownerUserId: actor.user.id, requestId: ids.requestId, quotationId: ids.quotationId, messageId: null, conversationId: ids.conversationId, disputeId: ids.disputeId, projectId: ids.projectId, context: tenderUpload ? "request" : context, storageKey: stored.key, displayName: display, mime: kind.mime, size: f.buffer.length, sha256: sha256(f.buffer), scanStatus: scan.status === "rejected" ? "quarantined" : scan.status, scanNote: scan.note, visibility: tenderUpload ? "buyer_only" : "participants" });
            } catch (e) {
              if (isDup(e)) continue;
              throw e;
            }
            if (context === "dispute" && ids.disputeId) await db().insert(s.disputeEvidence).values({ id: newId(), disputeId: ids.disputeId, uploadedByUserId: actor.user.id, storageKey: stored.key, displayName: display, mime: kind.mime, note: String(req.body?.note ?? "").slice(0, 400) || null });
            await audit(db(), { actorUserId: actor.user.id, actorRole: "buyer", action: "attachment.upload", entityType: "attachment", entityId: id, requestId: ids.requestId, after: { mime: kind.mime, size: f.buffer.length, context } });
          }
          out.push({ id, name: display, mime: kind.mime, size: f.buffer.length, warning: [warning, extraWarning].filter(Boolean).join(" ") || undefined });
        }
        return res.json({ files: out });
      } catch (e) {
        console.error("[upload] failed", (e as Error).message); void routeError(req, e, "upload");
        return res.status(500).json({ error: "Upload failed" });
      }
    });
  });

  app.get("/api/files/:id", async (req, res) => {
    try {
      const actor = await reqActor(req);
      if (!actor) return deny(res);
      const id = String(req.params.id);
      const att = (await db().select().from(s.attachments).where(eq(s.attachments.id, id)).limit(1))[0];
      if (att) {
        const ok = await canReadAttachment(actor, att);
        if (ok === "denied") return deny(res, 403);
        if (att.scanStatus === "quarantined" || att.scanStatus === "rejected") return res.status(451).json({ error: "File quarantined" });
        if (ok === "ok" && att.context !== "request") await audit(db(), { actorUserId: actor.user.id, actorRole: "user", action: "attachment.access", entityType: "attachment", entityId: att.id, requestId: att.requestId });
        res.setHeader("Cache-Control", "no-store").setHeader("X-Content-Type-Options", "nosniff");
        return res.redirect(302, await storageGetSignedUrl(att.storageKey, 300));
      }
      const vd = (await db().select().from(s.verificationDocuments).where(eq(s.verificationDocuments.id, id)).limit(1))[0];
      if (vd) {
        const staff = actor.staff && (actor.platformAdmin || staffCan(actor.roles.map((r) => r.role), "verification.review"));
        if (vd.ownerUserId !== actor.user.id && !staff) return deny(res, 403);
        if (vd.status === "quarantined") return res.status(451).json({ error: "File quarantined" });
        // held by the upload security check: only staff can open it (to review), never the public or other users
        if (vd.scanStatus === "quarantined" && !staff) return res.status(451).json({ error: "File quarantined" });
        if (staff) await audit(db(), { actorUserId: actor.user.id, actorRole: "staff", action: "verification.document_access", entityType: "verification_document", entityId: vd.id });
        res.setHeader("Cache-Control", "no-store").setHeader("X-Content-Type-Options", "nosniff");
        return res.redirect(302, await storageGetSignedUrl(vd.storageKey, 300));
      }
      return notFoundRes(res);
    } catch (e) {
      console.error("[file] failed", (e as Error).message); void routeError(req, e, "file");
      return res.status(500).json({ error: "Download failed" });
    }
  });

  registerPdfRoutes(app);
  registerEmailRoutes(app);
  registerScheduledRoutes(app);
  registerSeoRoutes(app);
}

/* -------------------------------------------------------------------- PDFs */

function pdfRes(res: Response, buffer: Buffer, filename: string) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="${filename.replace(/[^a-zA-Z0-9_.-]/g, "")}"`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  return res.send(buffer);
}

function registerPdfRoutes(app: Express) {
  const localeOf = (q: unknown): "ar" | "en" => (String(q ?? "ar").startsWith("en") ? "en" : "ar");
  const brandOf = async () => String(((await getSettings()).brand?.name as string | undefined) ?? "LabiBid");

  // tender evaluation report: PDF or Excel, committee only (see tenderReportData)
  app.get("/api/tender/:requestId/report.:ext", async (req, res) => {
    try {
      const actor = await reqActor(req);
      if (!actor) return deny(res);
      const ext = String(req.params.ext);
      if (ext !== "pdf" && ext !== "xlsx") return notFoundRes(res);
      const data = await tenderReportData(actor, String(req.params.requestId).slice(0, 26), localeOf(req.query.locale));
      const name = `tender-report-${data.request.requestNo}`;
      if (ext === "pdf") return pdfRes(res, await buildTenderReportPdf(data, await brandOf()), `${name}.pdf`);
      const buf = await buildTenderReportXlsx(data, await brandOf());
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="${name.replace(/[^a-zA-Z0-9_.-]/g, "")}.xlsx"`);
      res.setHeader("X-Content-Type-Options", "nosniff");
      return res.send(buf);
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === "NOT_FOUND") return notFoundRes(res);
      if (code === "FORBIDDEN") return deny(res, 403);
      if (code === "BAD_REQUEST") return res.status(400).json({ error: (e as Error).message });
      console.error("[tender-report]", e); void routeError(req, e, "tender-report");
      return res.status(500).json({ error: "Report failed" });
    }
  });

  app.get("/api/pdf/quotation/:id", async (req, res) => {
    try {
      const actor = await reqActor(req);
      if (!actor) return deny(res);
      const d = db();
      const q = (await d.select().from(s.quotations).where(eq(s.quotations.id, String(req.params.id))).limit(1))[0];
      if (!q) return notFoundRes(res);
      const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, q.requestId)).limit(1))[0];
      if (!r) return notFoundRes(res);
      const isProvider = q.providerUserId === actor.user.id;
      const isBuyer = !isProvider && (await isBuyerOf(actor, r.buyerUserId, r.buyerOrgId));
      if (!isProvider && !isBuyer) return deny(res, 404);
      if (!isProvider && q.status === "draft") return notFoundRes(res);
      let tnd: Awaited<ReturnType<typeof assertTenderViewer>> = null;
      if (isBuyer) {
        try { tnd = await assertTenderViewer(d, actor, r); } catch { return deny(res, 403); }
      }
      const sealed = (!sealedBidsOpen(r) || tenderHidesPrice(tnd, q.id)) && !isProvider;
      const items = sealed ? [] : await d.select().from(s.quotationItems).where(eq(s.quotationItems.quotationId, q.id));
      const p = (await d.select().from(s.providerProfiles).where(eq(s.providerProfiles.id, q.providerProfileId)).limit(1))[0];
      const revealed = isBuyer && r.status !== "published" && q.status === "accepted";
      const buffer = await buildQuotationPdf(
        {
          locale: localeOf(req.query.locale),
          request: { requestNo: r.requestNo, title: r.title, description: sealed ? null : r.description, emirateCode: r.emirateCode, city: r.city, executionMode: r.executionMode, startDate: r.startDate, quotesDeadline: r.quotesDeadline },
          quotation: { ...q, subtotal: sealed ? "0" : q.subtotal, discountTotal: sealed ? "0" : q.discountTotal, transportFee: sealed ? "0" : q.transportFee, installationFee: sealed ? "0" : q.installationFee, taxTotal: sealed ? "0" : q.taxTotal, grandTotal: sealed ? "0" : q.grandTotal, inclusions: sealed ? null : q.inclusions, exclusions: sealed ? null : q.exclusions, alternatives: sealed ? null : q.alternatives, notes: sealed ? null : q.notes },
          items: items.map((i) => ({ description: i.description, quantity: i.quantity, unit: i.unit, unitPrice: i.unitPrice, discountPct: i.discountPct, taxRatePct: i.taxRatePct, lineTotal: i.lineTotal, isAlternative: i.isAlternative })),
          providerStats: p ? { rating: p.reviewCount ? Math.round((p.ratingSum / p.reviewCount) * 10) / 10 : null, reviews: p.reviewCount, completed: p.completedCount, experience: p.experienceYears, verified: p.verificationStatus === "verified" } : null,
          revealedProvider: revealed && p ? { displayName: p.displayName, legalName: p.legalName, licenseNo: p.licenseNo } : null,
        },
        await brandOf(),
      );
      await audit(d, { actorUserId: actor.user.id, actorRole: isProvider ? "provider" : "buyer", action: "pdf.quotation", entityType: "quotation", entityId: q.id });
      return pdfRes(res, buffer, `quotation-${q.quoteNo}-${localeOf(req.query.locale)}.pdf`);
    } catch (e) {
      console.error("[pdf:quotation]", (e as Error).message); void routeError(req, e, "pdf:quotation");
      return res.status(500).json({ error: "Could not generate document" });
    }
  });

  app.get("/api/pdf/contract/:id", async (req, res) => {
    try {
      const actor = await reqActor(req);
      if (!actor) return deny(res);
      const d = db();
      const c = (await d.select().from(s.contracts).where(eq(s.contracts.id, String(req.params.id))).limit(1))[0];
      if (!c) return notFoundRes(res);
      const okC = dealAccess(actor, c, "quote.view");
      if (okC !== "ok") return sendDealDenied(res, okC);
      const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, c.requestId)).limit(1))[0];
      const p = (await d.select().from(s.projects).where(eq(s.projects.contractId, c.id)).limit(1))[0];
      const signatures = await d.select().from(s.contractSignatures).where(eq(s.contractSignatures.contractId, c.id));
      const snap = (c.snapshot ?? {}) as Record<string, unknown>;
      const items = (snap.items as Array<Record<string, string>> | undefined) ?? [];
      const prov = (await d.select().from(s.providerProfiles).where(partyProfileIs(c.providerUserId, c.providerOrgId)).limit(1))[0];
      const buyer = (await d.select({ name: s.users.name, email: s.users.email }).from(s.users).where(eq(s.users.id, c.buyerUserId)).limit(1))[0];
      const buyerOrg = c.buyerOrgId ? (await d.select({ name: s.organizations.name }).from(s.organizations).where(eq(s.organizations.id, c.buyerOrgId)).limit(1))[0] : null;
      const providerOrg = prov?.orgId ? (await d.select({ name: s.organizations.name }).from(s.organizations).where(eq(s.organizations.id, prov.orgId)).limit(1))[0] : null;
      const changes = p ? await d.select().from(s.changeOrders).where(and(eq(s.changeOrders.projectId, p.id), eq(s.changeOrders.status, "approved"))) : [];
      const reqSnap = (snap.request ?? {}) as Record<string, unknown>;
      const buffer = await buildContractPdf(
        {
          locale: localeOf(req.query.locale),
          contract: { contractNo: c.contractNo, type: c.type, status: c.status, total: c.total, currency: c.currency, issuedAt: c.issuedAt, buyerSignedAt: c.buyerSignedAt, providerSignedAt: c.providerSignedAt },
          request: { requestNo: r.requestNo, title: r.title, description: r.description, emirateCode: r.emirateCode, city: r.city, paymentTerms: r.paymentTerms, warrantyMonths: r.warrantyMonths, startDate: r.startDate },
          items: items.map((i) => ({ description: i.description, quantity: i.quantity, unit: i.unit, unitPrice: i.unitPrice, taxRatePct: i.taxRatePct, lineTotal: i.lineTotal })),
          buyer: { name: buyer?.name, email: buyer?.email, orgName: buyerOrg?.name ?? null, address: (() => { const pa = reqSnap.buyerPrivateAddress as { line1?: string; notes?: string } | null | undefined; return [pa?.line1, pa?.notes].filter(Boolean).join(" — ") || null; })() },
          provider: { displayName: prov?.displayName ?? "", legalName: prov?.legalName, licenseNo: prov?.licenseNo, licenseAuthority: prov?.licenseAuthority },
          changeOrders: changes.map((x) => ({ changeNo: x.changeNo, description: x.description, priceDelta: x.priceDelta })),
          signatures: {
            buyer: signatures.find((x) => x.side === "buyer") ? { typedName: signatures.find((x) => x.side === "buyer")!.typedName, signedAt: signatures.find((x) => x.side === "buyer")!.signedAt, documentHash: signatures.find((x) => x.side === "buyer")!.documentHash } : null,
            provider: signatures.find((x) => x.side === "provider") ? { typedName: signatures.find((x) => x.side === "provider")!.typedName, signedAt: signatures.find((x) => x.side === "provider")!.signedAt, documentHash: signatures.find((x) => x.side === "provider")!.documentHash } : null,
          },
          partial: Boolean(snap.partial),
          paymentStages: await (async () => {
            const loc = localeOf(req.query.locale);
            const st = await d.select().from(s.paymentStages).where(and(eq(s.paymentStages.contractId, c.id), eq(s.paymentStages.status, "active"))).orderBy(s.paymentStages.seq);
            if (!st.length) return undefined;
            const ms = p ? await d.select({ id: s.milestones.id, title: s.milestones.title }).from(s.milestones).where(eq(s.milestones.projectId, p.id)) : [];
            return st.map((x) => {
              const w = TRIGGER_LABEL[x.trigger][loc === "ar" ? "ar" : "en"];
              const when = x.trigger === "milestone" ? `${w}: ${ms.find((m) => m.id === x.milestoneId)?.title ?? ""}` : x.trigger === "date" && x.dueDate ? `${loc === "ar" ? "في" : "on"} ${x.dueDate.toISOString().slice(0, 10)}` : w;
              return { seq: x.seq, label: x.label, pct: x.pct, amount: x.amount, when };
            });
          })(),
        },
        await brandOf(),
      );
      await audit(d, { actorUserId: actor.user.id, actorRole: "user", action: "pdf.contract", entityType: "contract", entityId: c.id, requestId: c.requestId });
      return pdfRes(res, buffer, `contract-${c.contractNo}-${localeOf(req.query.locale)}.pdf`);
    } catch (e) {
      console.error("[pdf:contract]", (e as Error).message); void routeError(req, e, "pdf:contract");
      return res.status(500).json({ error: "Could not generate document" });
    }
  });

  app.get("/api/pdf/invoice/:id", async (req, res) => {
    try {
      const actor = await reqActor(req);
      if (!actor) return deny(res);
      const d = db();
      const inv = (await d.select().from(s.invoices).where(eq(s.invoices.id, String(req.params.id))).limit(1))[0];
      if (!inv) return notFoundRes(res);
      // the same rule as the invoice page: company members need invoice.view (finance, procurement, manager, owner)
      const okI = dealAccess(actor, { buyerUserId: inv.buyerUserId, buyerOrgId: inv.buyerOrgId, providerUserId: inv.providerUserId, providerOrgId: inv.providerOrgId }, "invoice.view");
      if (okI !== "ok") return sendDealDenied(res, okI);
      const items = await d.select().from(s.invoiceItems).where(eq(s.invoiceItems.invoiceId, inv.id));
      const prov = (await d.select().from(s.providerProfiles).where(partyProfileIs(inv.providerUserId, inv.providerOrgId)).limit(1))[0];
      const buyer = (await d.select({ name: s.users.name }).from(s.users).where(eq(s.users.id, inv.buyerUserId)).limit(1))[0];
      const buyerOrg = inv.buyerOrgId ? (await d.select({ name: s.organizations.name }).from(s.organizations).where(eq(s.organizations.id, inv.buyerOrgId)).limit(1))[0] : null;
      const proj = inv.projectId ? (await d.select({ projectNo: s.projects.projectNo }).from(s.projects).where(eq(s.projects.id, inv.projectId)).limit(1))[0] : null;
      const tax = (inv.taxRuleSnapshot ?? null) as { nameEn?: string; nameAr?: string; rate?: string } | null;
      const buffer = await buildInvoicePdf(
        {
          locale: localeOf(req.query.locale),
          invoice: { invoiceNo: inv.invoiceNo, type: inv.type, status: inv.status, currency: inv.currency, subtotal: inv.subtotal, taxTotal: inv.taxTotal, total: inv.total, amountPaid: inv.amountPaid, issuedAt: inv.issuedAt, dueDate: inv.dueDate, notes: inv.notes },
          items: items.map((i) => ({ description: i.description, quantity: i.quantity, unitPrice: i.unitPrice, taxRatePct: i.taxRatePct, lineTotal: i.lineTotal })),
          projectNo: proj?.projectNo ?? null,
          buyer: { name: buyer?.name, orgName: buyerOrg?.name ?? null },
          provider: { displayName: prov?.displayName ?? "", legalName: prov?.legalName, licenseNo: prov?.licenseNo },
          taxRule: tax,
        },
        await brandOf(),
      );
      await audit(d, { actorUserId: actor.user.id, actorRole: "user", action: "pdf.invoice", entityType: "invoice", entityId: inv.id, requestId: inv.requestId });
      return pdfRes(res, buffer, `invoice-${inv.invoiceNo}-${localeOf(req.query.locale)}.pdf`);
    } catch (e) {
      console.error("[pdf:invoice]", (e as Error).message); void routeError(req, e, "pdf:invoice");
      return res.status(500).json({ error: "Could not generate document" });
    }
  });

  app.get("/api/pdf/receipt/:id", async (req, res) => {
    try {
      const actor = await reqActor(req);
      if (!actor) return deny(res);
      const d = db();
      const rc = (await d.select().from(s.deliveryReceipts).where(eq(s.deliveryReceipts.id, String(req.params.id))).limit(1))[0];
      if (!rc) return notFoundRes(res);
      const p = (await d.select().from(s.projects).where(eq(s.projects.id, rc.projectId)).limit(1))[0];
      if (!p) return notFoundRes(res);
      const okR = dealAccess(actor, p, "quote.view");
      if (okR !== "ok") return sendDealDenied(res, okR);
      const prov = (await d.select().from(s.providerProfiles).where(partyProfileIs(p.providerUserId, p.providerOrgId)).limit(1))[0];
      const buyer = (await d.select({ name: s.users.name }).from(s.users).where(eq(s.users.id, p.buyerUserId)).limit(1))[0];
      const buyerOrg = p.buyerOrgId ? (await d.select({ name: s.organizations.name }).from(s.organizations).where(eq(s.organizations.id, p.buyerOrgId)).limit(1))[0] : null;
      const buffer = await buildReceiptPdf(
        {
          locale: localeOf(req.query.locale),
          receipt: { receiptNo: rc.receiptNo, type: rc.type, status: rc.status, createdAt: rc.createdAt, notes: rc.notes },
          project: { projectNo: p.projectNo, title: p.title },
          requestNo: (await d.select({ requestNo: s.serviceRequests.requestNo }).from(s.serviceRequests).where(eq(s.serviceRequests.id, p.requestId)).limit(1))[0]?.requestNo ?? "—",
          items: ((rc.items ?? []) as Array<{ title: string; status: string; amount?: string | null }>),
          buyer: { name: buyer?.name, orgName: buyerOrg?.name ?? null },
          provider: { displayName: prov?.displayName ?? "", legalName: prov?.legalName },
        },
        await brandOf(),
      );
      return pdfRes(res, buffer, `receipt-${rc.receiptNo}-${localeOf(req.query.locale)}.pdf`);
    } catch (e) {
      console.error("[pdf:receipt]", (e as Error).message); void routeError(req, e, "pdf:receipt");
      return res.status(500).json({ error: "Could not generate document" });
    }
  });
}

/* ------------------------------------------------------- email unsubscribe */

function unsubscribePage(title: string, body: string, form?: string) {
  const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
  return `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title></head>
<body style="font-family:Tahoma,'Segoe UI',Arial,sans-serif;background:#F5F7FA;color:#0F172A;margin:0;padding:40px 16px;"><main style="max-width:480px;margin:0 auto;background:#fff;border:1px solid #E2E8F0;border-radius:12px;padding:24px;line-height:1.8;">
<h1 style="font-size:18px;color:#13294B;margin-top:0;">${esc(title)}</h1><p>${body}</p>${form ?? ""}</main></body></html>`;
}

/**
 * One-click unsubscribe (RFC 8058). GET only shows a confirmation button, so link scanners that open URLs in emails
 * cannot unsubscribe anyone; POST (the button, or the mail client's one-click request) turns the category off.
 */
function registerEmailRoutes(app: Express) {
  const path = "/api/email/unsubscribe";
  app.get(path, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const ok = verifyUnsubscribe(ENV.emailLinkSecret, req.query.u, req.query.c, req.query.t);
    if (!ok) return res.status(400).type("html").send(unsubscribePage("رابط غير صالح · Invalid link", "هذا الرابط غير صالح أو ناقص.<br>This link is invalid or incomplete."));
    const action = `${path}?${new URLSearchParams({ u: String(ok.userId), c: ok.category, t: String(req.query.t) }).toString()}`;
    const form = `<form method="post" action="${action.replace(/&/g, "&amp;")}"><button type="submit" style="background:#0D9488;color:#fff;border:0;border-radius:8px;padding:10px 18px;font-size:15px;cursor:pointer;">إيقاف · Unsubscribe</button></form>`;
    res.type("html").send(unsubscribePage("إيقاف رسائل البريد · Stop emails", "اضغط الزر لإيقاف هذا النوع من رسائل البريد. تبقى الإشعارات داخل المنصة كما هي.<br>Press the button to stop this type of email. In-app notifications are not affected.", form));
  });
  app.post(path, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const ok = verifyUnsubscribe(ENV.emailLinkSecret, req.query.u, req.query.c, req.query.t);
    if (!ok || isMandatory(ok.category)) return res.status(400).type("html").send(unsubscribePage("رابط غير صالح · Invalid link", "هذا الرابط غير صالح أو ناقص.<br>This link is invalid or incomplete."));
    try {
      await setEmailCategory(ok.userId, ok.category, false);
      await audit(db(), { actorUserId: ok.userId, actorRole: "user", action: "email.unsubscribe", entityType: "user_settings", entityId: String(ok.userId), after: { category: ok.category } });
      return res.type("html").send(unsubscribePage("تم الإيقاف · Unsubscribed", "لن تصلك رسائل بريد من هذا النوع. يمكنك إعادة تفعيلها من إعدادات الإشعارات في المنصة.<br>You will no longer receive this type of email. You can turn it back on in the platform's notification settings."));
    } catch (e) {
      console.error("[email:unsubscribe]", (e as Error).message);
      return res.status(500).type("html").send(unsubscribePage("خطأ · Error", "تعذر حفظ التغيير. حاول مرة أخرى.<br>Could not save the change. Please try again."));
    }
  });
}

/* ------------------------------------------------------- scheduled callbacks */

function registerScheduledRoutes(app: Express) {
  app.post("/api/scheduled/cron", async (_req, res) => {
    if (!ENV.cronSecret) return res.status(404).json({ error: "Not found" });
    if (!hasValidCronSecret(_req)) return res.status(401).json({ error: "Invalid scheduler credentials" });
    try {
      const { runSweep } = await import("../services/workers");
      const result = await runSweep("scheduled");
      res.json({ ok: true, ...result });
    } catch (e) {
      console.error("[scheduled] failed", (e as Error).message); void routeError(_req, e, "scheduled");
      res.status(500).json({ ok: false, error: "Sweep failed" });
    }
  });
}

/* ----------------------------------------------------------------- SEO files */

async function registerSeoRoutes(app: Express) {
  // the configured public origin (APP_BASE_URL), else the planned domain
  const base = () => ENV.appBaseUrl || "https://labibid.com";
  app.get("/robots.txt", (_req, res) => {
    res.type("text/plain").send(`User-agent: *\nDisallow: /app\nDisallow: /provider\nDisallow: /company\nDisallow: /admin\nDisallow: /account\nDisallow: /support\nDisallow: /api\nAllow: /\nSitemap: ${base()}/sitemap.xml\n`);
  });
  app.get("/sitemap.xml", async (_req, res) => {
    try {
      const cats = await db().select({ slug: s.categories.slug, level: s.categories.level, updatedAt: s.categories.updatedAt }).from(s.categories).where(and(eq(s.categories.isActive, true), eq(s.categories.level, 1)));
      const pages = await db().select({ slug: s.cmsPages.slug, kind: s.cmsPages.kind, updatedAt: s.cmsPages.updatedAt }).from(s.cmsPages).where(eq(s.cmsPages.isPublished, true));
      const urls = [
        "/", "/categories", "/how-it-works", "/business", "/providers", "/providers/join", "/suppliers/join", "/help", "/faq", "/privacy", "/terms",
        ...cats.map((c) => `/categories/${c.slug}`),
        ...pages.filter((p) => p.kind !== "faq").map((p) => `/page/${p.slug}`),
        // a service in an emirate gets listed once a verified provider serves it there
        ...(await sitemapServicePaths()),
        // providers who chose to publish a page
        ...(await sitemapProviderPaths()),
      ];
      const unique = [...new Set(urls)];
      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${unique.map((u) => `  <url><loc>${base()}${u}</loc></url>`).join("\n")}\n</urlset>`;
      res.type("application/xml").setHeader("Cache-Control", "public, max-age=3600").send(xml);
    } catch {
      res.status(500).type("application/xml").send("<urlset/>");
    }
  });
}
