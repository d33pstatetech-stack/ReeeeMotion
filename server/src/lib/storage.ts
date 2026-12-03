/**
 * Storage backend abstraction for uploaded media.
 *
 * Three drivers:
 *   - `local`  : the historical behaviour — files live in server/uploads and
 *                are served by express.static at /uploads/<file>.
 *   - `s3`     : any S3-compatible bucket (AWS S3, Cloudflare R2, MinIO,
 *                Backblaze B2 S3 API, Wasabi, ...). Objects are PUT with
 *                SigV4 and served from `publicBaseUrl`, or from the
 *                bucket's own URL when no CDN is configured.
 *   - `http`   : a generic "PUT a file here" gateway (a Worker, a presigned
 *                upload proxy, ngrok, ...). Configure endpoint + optional
 *                Authorization header + public base URL.
 *
 * Rendered MP4s intentionally stay on local disk: the renderer needs a real
 * file path and the download is streamed straight from the server. Cloud
 * storage covers the Media Bin (the big files), which is what fills disks.
 */
import fs from "fs";
import {
  signRequest,
  sha256File,
  UNSIGNED_PAYLOAD,
} from "./sigv4";
import type { StorageSettings } from "./appSettings";

export interface StoredObject {
  /** Object key / filename within the backend. */
  key: string;
  /** Publicly fetchable URL for the object. */
  url: string;
}

export interface StorageProbeResult {
  ok: boolean;
  detail: string;
  /** Public URL of the probe object, when the backend handed one back. */
  url?: string;
}

export interface StorageBackend {
  driver: StorageSettings["driver"];
  put: (filePath: string, filename: string, mime: string) => Promise<StoredObject>;
  remove: (filename: string) => Promise<void>;
  /** Write + read + delete a tiny object to verify the config end to end. */
  probe: () => Promise<StorageProbeResult>;
  /** Short, human-readable description of where files go. */
  describe: () => string;
}

function joinUrl(base: string, key: string): string {
  const trimmed = base.replace(/\/+$/, "");
  const encodedKey = key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `${trimmed}/${encodedKey}`;
}

function trimSlashes(value: string): string {
  return value.replace(/^\/+/, "").replace(/\/+$/, "");
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/** Fetch a response and turn non-2xx into an Error that includes the body. */
async function ensureOk(res: Response, action: string): Promise<Response> {
  if (res.ok) return res;
  let detail = "";
  try {
    detail = (await res.text()).slice(0, 400);
  } catch {
    /* body already consumed / empty */
  }
  throw new Error(
    `${action} failed: HTTP ${res.status}${detail ? ` — ${detail}` : ""}`,
  );
}

// --------------------------------------------------------------------------
// Local disk
// --------------------------------------------------------------------------

export function createLocalBackend(options: {
  uploadDir: string;
  publicHost: string;
}): StorageBackend {
  return {
    driver: "local",
    describe: () => `Local disk (${options.uploadDir})`,
    async put(_filePath, filename) {
      return {
        key: filename,
        url: `${options.publicHost}/uploads/${filename}`,
      };
    },
    async remove(filename) {
      const full = `${options.uploadDir}/${filename}`;
      if (fs.existsSync(full)) fs.unlinkSync(full);
    },
    async probe() {
      try {
        fs.mkdirSync(options.uploadDir, { recursive: true });
        const probeFile = `${options.uploadDir}/.storage-probe`;
        fs.writeFileSync(probeFile, "ok");
        fs.unlinkSync(probeFile);
        return { ok: true, detail: `Writable: ${options.uploadDir}` };
      } catch (err) {
        return { ok: false, detail: errorMessage(err) };
      }
    },
  };
}

// --------------------------------------------------------------------------
// S3-compatible
// --------------------------------------------------------------------------

function s3Endpoint(settings: StorageSettings): URL {
  const endpoint = new URL(settings.endpoint);
  const virtualHost = !settings.forcePathStyle && !!settings.bucket;
  if (virtualHost) {
    endpoint.host = `${settings.bucket}.${endpoint.host}`;
  }
  return endpoint;
}

function s3ObjectUrl(settings: StorageSettings, key: string): string {
  if (settings.publicBaseUrl) return joinUrl(settings.publicBaseUrl, key);
  const endpoint = new URL(settings.endpoint);
  if (settings.forcePathStyle) {
    return joinUrl(`${endpoint.origin}/${settings.bucket}`, key);
  }
  return joinUrl(`${endpoint.protocol}//${settings.bucket}.${endpoint.host}`, key);
}

function keyWithPrefix(prefix: string, filename: string): string {
  const clean = trimSlashes(prefix);
  return clean ? `${clean}/${filename}` : filename;
}

function s3Key(settings: StorageSettings, filename: string): string {
  return keyWithPrefix(settings.keyPrefix, filename);
}

export function createS3Backend(settings: StorageSettings): StorageBackend {
  const deleteObject = async (key: string): Promise<void> => {
    const url = s3Endpoint(settings);
    url.pathname = settings.forcePathStyle
      ? `/${settings.bucket}/${key}`
      : `/${key}`;
    const signed = signRequest({
      method: "DELETE",
      url,
      payloadHash: UNSIGNED_PAYLOAD,
      region: settings.region || "auto",
      accessKeyId: settings.accessKeyId,
      secretAccessKey: settings.secretAccessKey,
    });
    const res = await fetch(url, {
      method: "DELETE",
      headers: {
        Authorization: signed.authorization,
        "x-amz-date": signed.amzDate,
        "x-amz-content-sha256": signed.payloadHash,
      },
    });
    // S3 answers 204; some gateways answer 200. 404 means already gone.
    if (res.status === 404) return;
    await ensureOk(res, "S3 DELETE");
  };

  const putObject = async (
    filePath: string,
    key: string,
    mime: string,
  ): Promise<StoredObject> => {
    const url = s3Endpoint(settings);
    url.pathname = settings.forcePathStyle
      ? `/${settings.bucket}/${key}`
      : `/${key}`;
    const payloadHash = await sha256File(filePath);
    const signed = signRequest({
      method: "PUT",
      url,
      payloadHash,
      region: settings.region || "auto",
      accessKeyId: settings.accessKeyId,
      secretAccessKey: settings.secretAccessKey,
    });
    const body = fs.createReadStream(filePath);
    const res = await fetch(url, {
      method: "PUT",
      headers: {
        Authorization: signed.authorization,
        "x-amz-date": signed.amzDate,
        "x-amz-content-sha256": signed.payloadHash,
        "Content-Type": mime || "application/octet-stream",
        "Content-Length": String(fs.statSync(filePath).size),
      },
      body: body as unknown as ReadableStream,
      // Node's fetch needs this for a streamed body.
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    await ensureOk(res, "S3 PUT");
    return { key, url: s3ObjectUrl(settings, key) };
  };

  return {
    driver: "s3",
    describe: () =>
      `S3-compatible bucket "${settings.bucket}" at ${settings.endpoint}`,
    async put(filePath, filename, mime) {
      const key = s3Key(settings, filename);
      return putObject(filePath, key, mime);
    },
    async remove(filename) {
      await deleteObject(s3Key(settings, filename));
    },
    async probe() {
      const key = keyWithPrefix(
        settings.keyPrefix,
        `.storage-probe-${Date.now()}.txt`,
      );
      const tmp = `/tmp/remotion-storage-probe-${Date.now()}.txt`;
      try {
        fs.writeFileSync(tmp, "remotion-editor storage probe");
        const stored = await putObject(tmp, key, "text/plain");
        // A public URL only verifies if one was configured; a private bucket
        // will answer 403, which is expected and not a config failure.
        let readable = "not checked (no public base URL)";
        if (settings.publicBaseUrl) {
          const res = await fetch(stored.url);
          readable = res.ok ? "public URL readable" : `public URL HTTP ${res.status}`;
        }
        await deleteObject(key);
        return {
          ok: true,
          detail: `Upload + delete succeeded. ${readable}.`,
          url: settings.publicBaseUrl ? stored.url : undefined,
        };
      } catch (err) {
        return { ok: false, detail: errorMessage(err) };
      } finally {
        try {
          fs.unlinkSync(tmp);
        } catch {
          /* already gone */
        }
      }
    },
  };
}

// --------------------------------------------------------------------------
// Custom HTTP gateway
// --------------------------------------------------------------------------

function httpObjectUrl(settings: StorageSettings, key: string): string {
  if (settings.publicBaseUrl) return joinUrl(settings.publicBaseUrl, key);
  return joinUrl(settings.endpoint, key);
}

export function createHttpBackend(settings: StorageSettings): StorageBackend {
  const key = (filename: string) => keyWithPrefix(settings.keyPrefix, filename);

  const headersFor = (extra: Record<string, string>): Record<string, string> => {
    const headers: Record<string, string> = { ...extra };
    if (settings.httpAuthorization) {
      headers.Authorization = settings.httpAuthorization;
    }
    return headers;
  };

  return {
    driver: "http",
    describe: () => `HTTP gateway at ${settings.endpoint}`,
    async put(filePath, filename, mime) {
      const objectKey = key(filename);
      const url = joinUrl(settings.endpoint, objectKey);
      const res = await fetch(url, {
        method: "PUT",
        headers: headersFor({
          "Content-Type": mime || "application/octet-stream",
          "Content-Length": String(fs.statSync(filePath).size),
        }),
        body: fs.createReadStream(filePath) as unknown as ReadableStream,
        duplex: "half",
      } as RequestInit & { duplex: "half" });
      await ensureOk(res, "HTTP gateway PUT");
      return { key: objectKey, url: httpObjectUrl(settings, objectKey) };
    },
    async remove(filename) {
      const objectKey = key(filename);
      const res = await fetch(joinUrl(settings.endpoint, objectKey), {
        method: "DELETE",
        headers: headersFor({}),
      });
      if (res.status === 404) return;
      await ensureOk(res, "HTTP gateway DELETE");
    },
    async probe() {
      const objectKey = key(`.storage-probe-${Date.now()}.txt`);
      const url = joinUrl(settings.endpoint, objectKey);
      try {
        const res = await fetch(url, {
          method: "PUT",
          headers: headersFor({ "Content-Type": "text/plain" }),
          body: "remotion-editor storage probe",
        });
        await ensureOk(res, "HTTP gateway probe PUT");
        const del = await fetch(url, {
          method: "DELETE",
          headers: headersFor({}),
        });
        return {
          ok: true,
          detail: del.ok
            ? "Upload + delete succeeded."
            : `Upload succeeded, delete returned HTTP ${del.status}.`,
        };
      } catch (err) {
        return { ok: false, detail: errorMessage(err) };
      }
    },
  };
}

/**
 * Build the backend for the current settings. `local` ignores cloud fields.
 */
export function createStorageBackend(options: {
  settings: StorageSettings;
  uploadDir: string;
  publicHost: string;
}): StorageBackend {
  const { settings } = options;
  if (settings.driver === "s3") return createS3Backend(settings);
  if (settings.driver === "http") return createHttpBackend(settings);
  return createLocalBackend(options);
}
