import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Checks Meta's X-Hub-Signature-256 over the raw request body. The comparison
 * is constant-time so the header cannot be guessed byte by byte.
 */
export function verifySignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  appSecret: string,
): boolean {
  if (!signatureHeader) return false;
  const prefix = "sha256=";
  if (!signatureHeader.startsWith(prefix)) return false;

  const provided = Buffer.from(signatureHeader.slice(prefix.length), "hex");
  if (provided.length !== 32) return false;

  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  return timingSafeEqual(provided, expected);
}
