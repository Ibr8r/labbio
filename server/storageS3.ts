/**
 * Direct S3 storage (AWS S3, or any S3-compatible store such as Cloudflare R2 or MinIO).
 * Used instead of the Manus Forge gateway when S3_BUCKET is set. Objects keep the same keys
 * (public/..., private/...), so files copied from the old store keep working.
 *
 *   S3_BUCKET        bucket name (required to enable)
 *   S3_REGION        e.g. me-central-1 (falls back to AWS_REGION)
 *   S3_ENDPOINT      only for non-AWS stores (R2, MinIO); omit for AWS
 *   S3_FORCE_PATH_STYLE=1   for MinIO-style endpoints
 *   credentials: AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY, or the platform's role (standard AWS chain)
 *
 * The bucket stays private: every read goes through a short-lived signed URL issued after the app's own checks.
 */
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

let client: S3Client | null = null;
let clientFor = "";

export function s3Configured(): boolean {
  return Boolean(process.env.S3_BUCKET?.trim());
}

function s3(): { c: S3Client; bucket: string } {
  const bucket = process.env.S3_BUCKET!.trim();
  const region = process.env.S3_REGION || process.env.AWS_REGION || "me-central-1";
  const endpoint = process.env.S3_ENDPOINT || undefined;
  const sig = `${region}|${endpoint ?? ""}|${process.env.S3_FORCE_PATH_STYLE ?? ""}`;
  if (!client || clientFor !== sig) {
    client = new S3Client({ region, endpoint, forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "1" });
    clientFor = sig;
  }
  return { c: client, bucket };
}

export async function s3Put(key: string, data: Buffer | Uint8Array | string, contentType: string): Promise<void> {
  const { c, bucket } = s3();
  const body = typeof data === "string" ? Buffer.from(data) : data;
  await c.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType, ServerSideEncryption: process.env.S3_ENDPOINT ? undefined : "AES256" }));
}

export async function s3SignedGet(key: string, expiresSeconds: number): Promise<string> {
  const { c, bucket } = s3();
  return getSignedUrl(c, new GetObjectCommand({ Bucket: bucket, Key: key }), { expiresIn: expiresSeconds });
}
