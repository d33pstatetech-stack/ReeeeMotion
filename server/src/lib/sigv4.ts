/**
 * Minimal AWS Signature Version 4 signer for S3-compatible object storage
 * (AWS S3, Cloudflare R2, MinIO, Backblaze B2's S3 API, Wasabi, ...).
 *
 * We implement it here instead of pulling in aws-sdk because the whole app
 * only needs two operations (PUT Object + DELETE Object) and the server is
 * deliberately dependency-light. The implementation follows the "Signature
 * Version 4 signing process" section of the AWS docs:
 *
 *   https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv.html
 *
 * Only header-based auth with a SHA-256 payload hash is supported (no
 * presigned URLs, no chunked/signing-stream). That is enough for uploads of
 * whole objects, which is exactly what the media bin does.
 */
import crypto from "crypto";
import fs from "fs";

export interface SigV4Input {
  method: "PUT" | "DELETE" | "GET" | "HEAD";
  /** Full request URL, including the bucket / object path. */
  url: URL;
  /** Hex SHA-256 of the request body (use the UNSIGNED-PAYLOAD constant to skip). */
  payloadHash: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /**
   * Additional headers that MUST be part of the signature (e.g. Range,
   * Content-Type). Names are lower-cased and sorted with the three core
   * headers, exactly as SigV4 requires.
   */
  extraSignedHeaders?: Record<string, string>;
  /** Injectable clock so tests can produce deterministic signatures. */
  now?: Date;
}

/** Constant accepted by S3 for header-authenticated requests over HTTPS. */
export const UNSIGNED_PAYLOAD = "UNSIGNED-PAYLOAD";

/** RFC 3986 encoding, as required by SigV4 (stricter than encodeURIComponent). */
function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (ch) =>
    `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodePath(pathname: string): string {
  return pathname
    .split("/")
    .map((segment) => encodeRfc3986(segment))
    .join("/");
}

function sha256Hex(data: string | Buffer): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function hmac(key: string | Buffer, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data).digest();
}

function amzDateStamp(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

/**
 * Hash a file on disk with SHA-256 without loading it all into memory.
 * Uploads can be up to 500 MB, so streaming matters.
 */
export async function sha256File(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * Build the `Authorization` header value plus the `x-amz-date` /
 * `x-amz-content-sha256` headers that must accompany it.
 */
export function signRequest(input: SigV4Input): {
  authorization: string;
  amzDate: string;
  payloadHash: string;
} {
  const { method, url, payloadHash, region, accessKeyId, secretAccessKey } =
    input;
  const now = input.now ?? new Date();
  const { amzDate, dateStamp } = amzDateStamp(now);

  const host = url.host;
  const canonicalUri = encodePath(url.pathname || "/");
  const canonicalQuery = Array.from(url.searchParams.entries())
    .map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");

  // By default only these three headers are signed; every one of them is set
  // by us, so there is nothing a caller can forget to include. Callers that
  // sign extra headers (Range, Content-Type, ...) get them merged in here so
  // the canonical request and SignedHeaders list can never disagree.
  const signedHeaderMap: Record<string, string> = {
    host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  for (const [name, value] of Object.entries(
    input.extraSignedHeaders ?? {},
  )) {
    signedHeaderMap[name.toLowerCase()] = value.trim();
  }
  const signedHeaderNames = Object.keys(signedHeaderMap).sort();
  const canonicalHeaders = signedHeaderNames
    .map((name) => `${name}:${signedHeaderMap[name]}\n`)
    .join("");
  const signedHeaders = signedHeaderNames.join(";");

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, "s3");
  const kSigning = hmac(kService, "aws4_request");
  const signature = crypto
    .createHmac("sha256", kSigning)
    .update(stringToSign)
    .digest("hex");

  return {
    authorization:
      `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`,
    amzDate,
    payloadHash,
  };
}
