# Media storage backends

Uploaded media (video, images, audio) can live on this machine or in a cloud
bucket. Rendered MP4s always stay on local disk because `@remotion/renderer`
writes to a real file path and the download is streamed from the server.

Configure it in **Settings → Cloud storage** (see [`SETTINGS.md`](./SETTINGS.md)).

---

## Drivers at a glance

| Driver | Use it when | Writes | Reads |
| --- | --- | --- | --- |
| `local` (default) | Single machine, no cloud account | `server/uploads/` | `${PUBLIC_HOST}/uploads/<file>` |
| `s3` | AWS S3, Cloudflare R2, MinIO, Backblaze B2, Wasabi, Ceph | `PUT` object with SigV4 | `publicBaseUrl/<key>` or the bucket's own URL |
| `http` | You have an upload gateway / Worker / presigned proxy | `PUT <endpoint>/<key>` | `publicBaseUrl/<key>` or `<endpoint>/<key>` |

Every upload is received onto local disk first (so a 500 MB file never sits in
memory), then handed to the driver; for cloud drivers the staged file is
deleted after a successful upload and on any failure.

---

## Local disk

```text
server/uploads/    ← files
/uploads/<file>    ← served by express.static with byte-range support
```

`PUBLIC_HOST` (default `http://localhost:3001`) is the origin baked into the
media URLs. Set it when the server is reachable at another address, e.g.
`PUBLIC_HOST=https://editor.example.com`.

Files are swept after `UPLOAD_TTL_HOURS` (default 168 = 7 days). Deleting an
asset in the Media Bin also deletes the file.

---

## S3-compatible buckets

### Fields

| Field | Example |
| --- | --- |
| Endpoint | `https://s3.us-east-1.amazonaws.com` (AWS), `https://<account>.r2.cloudflarestorage.com` (R2), `http://127.0.0.1:9000` (MinIO) |
| Bucket | `editor-media` |
| Region | `us-east-1` (AWS), `auto` (R2), `us-east-1` (MinIO default) |
| Access key ID / Secret | Credentials for a user that can `s3:PutObject` and `s3:DeleteObject` on the bucket (add `s3:GetObject` if the bucket is public-read) |
| Public base URL | `https://cdn.example.com` or `https://<bucket>.s3.<region>.amazonaws.com` |
| Key prefix | `media/` (optional) |
| Path-style URLs | On for MinIO and most self-hosted servers; off for AWS/R2 |

### Provider notes

- **AWS S3** — create a bucket, keep *Block all public access* on and serve
  through CloudFront (set **Public base URL** to the distribution domain), or
  turn public read on for the bucket. Least-privilege policy:

  ```json
  {
    "Version": "2012-10-17",
    "Statement": [
      {
        "Effect": "Allow",
        "Action": ["s3:PutObject", "s3:DeleteObject", "s3:GetObject"],
        "Resource": "arn:aws:s3:::editor-media/media/*"
      }
    ]
  }
  ```

- **Cloudflare R2** — endpoint is
  `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`, region `auto`, path-style
  **off**. For the browser to load media, either enable the bucket's public
  `r2.dev` domain / a custom domain and put it in **Public base URL**, or add
  a CORS rule allowing `GET` from the editor origin.
- **MinIO** — endpoint `http://host:9000`, region usually `us-east-1`,
  path-style **on**, `mc anonymous set download local/editor-media` for public
  reads.
- **Backblaze B2** — S3 endpoint `https://s3.us-west-004.backblazeb2.com`,
  region matching the endpoint, path-style **off**.

### How URLs are built

```
publicBaseUrl set      → <publicBaseUrl>/<keyPrefix><filename>
path-style, no base    → <endpoint>/<bucket>/<keyPrefix><filename>
virtual-host, no base  → <scheme>://<bucket>.<endpoint-host>/<keyPrefix><filename>
```

The same key is rebuilt for `DELETE`, so removing an asset in the Media Bin
deletes the object.

### Signing

Requests are signed with AWS Signature Version 4 (header auth, single-chunk
payload, SHA-256 of the file computed by streaming). No SDK is involved.

The signer is verified against AWS's published reference example:

```bash
cd server && npx tsx scripts/verify-sigv4.ts
# ✓ SigV4 matches AWS's published GET Object example
```

### CORS

Media URLs are fetched by the browser (`<video>`, `<img>`, `fetch` for the
download). If the bucket is not publicly readable, or is on another origin,
add a CORS rule:

```json
[{ "AllowedOrigins": ["http://localhost:5173"], "AllowedMethods": ["GET", "HEAD"], "AllowedHeaders": ["*"], "MaxAgeSeconds": 3000 }]
```

---

## Custom HTTP gateway

Use this when an intermediary (Cloudflare Worker, API gateway, presigned-upload
service) owns the credentials.

- **Upload:** `PUT <endpoint>/<keyPrefix><filename>` with `Content-Type` and
  `Content-Length`, plus `Authorization` if configured.
- **Delete:** `DELETE <endpoint>/<keyPrefix><filename>`.
- **Read:** files must be reachable at **Public base URL** (or the endpoint
  itself if it doubles as a file server).
- Any 2xx is treated as success; the response body is ignored. A 404 on delete
  is treated as "already gone".
- The gateway must accept a streamed body (the server streams the file rather
  than buffering it).

**Test connection** performs a real `PUT` + `DELETE` of a
`.storage-probe-<timestamp>.txt` object.

---

## Verifying a backend without the UI

```bash
# what is configured right now (secrets redacted)
curl -s http://127.0.0.1:3001/api/settings

# probe using the SAVED config
curl -s -X POST http://127.0.0.1:3001/api/settings/storage/test -d '{}' -H 'Content-Type: application/json'

# upload a file
curl -s -F "files=@clip.mp4;type=video/mp4" http://127.0.0.1:3001/api/upload
```

The upload response's `url` is exactly what the editor puts in the timeline.

---

## Limitations and gotchas

- **Objects are not TTL-swept.** The hourly sweeper only touches local
  `uploads/` and `renders/`. Delete media in the bin (or via lifecycle rules on
  the bucket) to reclaim cloud storage.
- **One object per upload.** Files are streamed in a single `PUT`; the 500 MB
  per-file limit keeps this within S3's single-PUT ceiling. Multipart uploads
  are not implemented.
- **No server-side image processing.** Thumbnails are the browser's own
  rendering of the stored file, so the object must be readable by the browser.
- **Switching backends does not migrate existing media.** Old URLs keep working
  only while the old backend still serves them.
- **Renders stay local.** If you deploy the server to an ephemeral filesystem,
  download renders promptly or mount a volume.
- **Secrets live in the settings file.** Back it up securely and never commit
  `server/.data/`.
