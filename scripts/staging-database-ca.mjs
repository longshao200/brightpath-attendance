/**
 * Verified trust anchor for manual Staging PostgreSQL operator tools (never imported by the app).
 *
 * Supabase Postgres and Session Pooler certificates chain to the private "Supabase Root 2021 CA",
 * which is not in Node's bundled roots. Operators supply the reviewed certificate through
 * STAGING_DATABASE_CA_FILE; it is used as the explicit `ca` (replacing, not extending, the default
 * roots) together with rejectUnauthorized and hostname verification. Follows the Test pooler
 * pattern in scripts/bootstrap-test-database.mjs and additionally pins the expected fingerprint.
 */
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";

/**
 * SHA-256 fingerprint of "Supabase Root 2021 CA" (O=Supabase Inc; valid 2021-04-28 to 2031-04-26),
 * the root Supabase documents for verify-full on Postgres and the Session Pooler. Operators must
 * independently confirm it against the certificate downloaded from the Staging project's
 * Database Settings > SSL Configuration. A Supabase CA rotation requires a reviewed change here.
 */
export const SUPABASE_ROOT_2021_CA_SHA256 =
  "80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA";
export const STAGING_CA_ERROR_CODES = Object.freeze([
  "STAGING_CA_FILE_REQUIRED", "STAGING_CA_FILE_INVALID", "STAGING_CA_FINGERPRINT_MISMATCH",
]);
const MAX_CA_FILE_BYTES = 65_536;
const singlePemCertificate = /^\s*-----BEGIN CERTIFICATE-----\s+[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*$/;

export class StagingCaFileError extends Error {
  constructor(code) { super(code); this.name = "StagingCaFileError"; this.code = code; }
}

/**
 * Returns the PEM only if the file holds exactly one currently valid, self-signed X509 CA
 * (<= 64 KiB; no keys or bundles) whose SHA-256 fingerprint equals `expectedSha256`.
 * Errors carry fixed codes only; the path and file contents are never included.
 */
export function loadStagingCaFile(path, { expectedSha256 = SUPABASE_ROOT_2021_CA_SHA256, now = Date.now(), read = readFileSync } = {}) {
  if (typeof path !== "string" || !path) throw new StagingCaFileError("STAGING_CA_FILE_REQUIRED");
  let pem, certificate;
  try {
    pem = read(path, "utf8");
    if (typeof pem !== "string" || Buffer.byteLength(pem) > MAX_CA_FILE_BYTES || !singlePemCertificate.test(pem)) throw new Error();
    certificate = new X509Certificate(pem);
  } catch {
    throw new StagingCaFileError("STAGING_CA_FILE_INVALID");
  }
  if (!certificate.ca || !(Date.parse(certificate.validFrom) <= now) || !(Date.parse(certificate.validTo) > now)
      || !certificate.checkIssued(certificate) || !certificate.verify(certificate.publicKey)) {
    throw new StagingCaFileError("STAGING_CA_FILE_INVALID");
  }
  if (certificate.fingerprint256 !== expectedSha256) throw new StagingCaFileError("STAGING_CA_FINGERPRINT_MISMATCH");
  return pem;
}
