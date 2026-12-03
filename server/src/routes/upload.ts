import { Router } from "express";
import type express from "express";
import multer from "multer";
import path from "path";
import fs from "fs";
import { nanoid } from "nanoid";
import type { StorageBackend } from "../lib/storage";

/** Hard cap shared by the multer field limit and the error message. */
const MAX_FILES_PER_REQUEST = 20;
/** Per-file cap, mirrored in the client's upload hint. */
const MAX_FILE_BYTES = 1024 * 1024 * 500;

const ACCEPTED_MIME = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/x-wav",
  "audio/ogg",
  "audio/webm",
  "audio/aac",
  "audio/x-m4a",
  "audio/mp4",
  "audio/flac",
]);

function extFor(mime: string, originalName: string) {
  const fromName = path.extname(originalName).toLowerCase();
  if (fromName) return fromName;
  switch (mime) {
    case "video/mp4":
      return ".mp4";
    case "video/webm":
      return ".webm";
    case "video/quicktime":
      return ".mov";
    case "image/png":
      return ".png";
    case "image/jpeg":
    case "image/jpg":
      return ".jpg";
    case "image/webp":
      return ".webp";
    case "image/gif":
      return ".gif";
    case "audio/mpeg":
    case "audio/mp3":
      return ".mp3";
    case "audio/wav":
    case "audio/x-wav":
      return ".wav";
    case "audio/ogg":
      return ".ogg";
    case "audio/aac":
      return ".aac";
    case "audio/x-m4a":
    case "audio/mp4":
      return ".m4a";
    case "audio/flac":
      return ".flac";
    case "audio/webm":
      return ".webm";
    default:
      return "";
  }
}

function detectKind(mimetype: string, originalName: string): "video" | "image" | "audio" {
  if (mimetype.startsWith("audio/")) return "audio";
  if (mimetype.startsWith("video/")) return "video";
  if (mimetype.startsWith("image/")) return "image";
  // Fallback to extension for clients that send generic octet-stream.
  const ext = path.extname(originalName).toLowerCase();
  if (/^\.(mp4|webm|mov|m4v)$/i.test(ext)) return "video";
  if (/^\.(png|jpe?g|webp|gif)$/i.test(ext)) return "image";
  if (/^\.(mp3|wav|ogg|m4a|flac|aac)$/i.test(ext)) return "audio";
  return "video";
}

/**
 * Uploads are received onto local disk first (multer's disk storage keeps
 * memory flat for 500 MB files), then handed to the configured storage
 * backend. For the `local` driver that is already the final destination, so
 * the staged file is kept; for cloud drivers it is deleted after a
 * successful upload.
 */
export function uploadRouter(options: {
  uploadDir: string;
  getBackend: () => StorageBackend;
}) {
  const { uploadDir, getBackend } = options;

  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDir),
    filename: (_req, file, cb) => {
      const id = nanoid(10);
      const ext = extFor(file.mimetype, file.originalname);
      cb(null, `${id}${ext}`);
    },
  });

  const upload = multer({
    storage,
    limits: { fileSize: MAX_FILE_BYTES },
    fileFilter: (_req, file, cb) => {
      if (ACCEPTED_MIME.has(file.mimetype)) cb(null, true);
      else cb(new Error(`Unsupported media type: ${file.mimetype}`));
    },
  });

  const router = Router();

  // POST /api/upload  (multipart field name: "files")
  router.post("/", upload.array("files", MAX_FILES_PER_REQUEST), async (req, res) => {
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    const backend = getBackend();
    const discard = (file: Express.Multer.File) => {
      try {
        if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
      } catch {
        /* best effort */
      }
    };

    try {
      const payload = [];
      for (const file of files) {
        const kind = detectKind(file.mimetype, file.originalname);
        const stored = await backend.put(file.path, file.filename, file.mimetype);
        if (backend.driver !== "local") discard(file);
        payload.push({
          id: path.parse(file.filename).name,
          name: file.originalname,
          filename: file.filename,
          url: stored.url,
          mime: file.mimetype,
          kind,
          size: file.size,
        });
      }
      return res.json({ assets: payload, driver: backend.driver });
    } catch (err) {
      for (const file of files) discard(file);
      // eslint-disable-next-line no-console
      console.error("[upload] storage backend failed", err);
      const message = String((err as Error)?.message ?? err);
      return res.status(502).json({
        error: `Storage upload failed: ${message}. Check Settings → Cloud storage.`,
      });
    }
  });

  // Translate multer's rejection codes into explicit, user-facing messages.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  router.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err && typeof err === "object" && "code" in err) {
      const code = (err as { code?: string }).code;
      if (code === "LIMIT_UNEXPECTED_FILE") {
        return res.status(400).json({
          error: `Too many files: upload at most ${MAX_FILES_PER_REQUEST} files per request.`,
        });
      }
      if (code === "LIMIT_FILE_SIZE") {
        return res.status(400).json({
          error: "File too large: the per-file limit is 500 MB.",
        });
      }
    }
    const message = err instanceof Error ? err.message : String(err);
    return res.status(400).json({ error: message });
  });

  // DELETE /api/upload/:filename -> remove a previously uploaded media file
  // from whichever backend currently holds it.
  router.delete("/:filename", async (req, res) => {
    const safe = path.basename(req.params.filename);
    if (!safe || safe === "." || safe === "..") {
      return res.status(400).json({ error: "invalid filename" });
    }
    try {
      await getBackend().remove(safe);
      return res.json({ ok: true });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error("[upload] delete failed", err);
      return res
        .status(502)
        .json({ error: String((err as Error)?.message ?? err) });
    }
  });

  return router;
}
