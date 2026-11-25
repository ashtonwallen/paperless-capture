# Paperless Capture

Scan, save, done. Phone-first web app that gets paper into a [Paperless-ngx](https://docs.paperless-ngx.com/) archive with as little effort as possible.

## What it does

- **Capture.** Opens the camera. Each photo is cropped, straightened and cleaned up on the device. PDFs and files work too, from the picker, drag-and-drop or the phone's Share menu.
- **Checks.** Blurry, dark, cut-off and blank pages get flagged. Blank backs are dropped.
- **Batches.** Split a stack at blank sheets, or scan fronts then backs and let it interleave them.
- **Outbox.** Captures stay on the phone until Paperless confirms them. Offline or server down, it retries on its own.
- **Duplicates.** Caught by checksum before upload, and by page fingerprint for re-scans.
- **Review.** Once Paperless reads the text, the app suggests sender, type, tags, amount, due date and a title in your house style. One tap files it.
- **Follow-ups.** Mark a document Pay, Reply, Renewal, Warranty or Tax with a date. *Coming up* lists what's due.
- **Find.** Full-text search across the archive.

## Privacy

Image work, PDF building and text parsing run on the device. The page talks only to its own server, and the server forwards only `/api/*` to your Paperless. No third parties, no CDNs, no analytics. The API token stays in the browser.

## Run

Node 18+. No `npm install`.

```bash
cp .env.example .env    # set PAPERLESS_URL
node server.js
```

Open `http://<this-machine>:8484` and paste your Paperless API token.

On a phone, use HTTPS for offline launch, install to home screen and Share to Capture. Put it behind the same reverse proxy as Paperless, or set `TLS_CERT` and `TLS_KEY`.

Try it without an archive:

```bash
node dev/dev.js    # mock Paperless + the app on http://localhost:8484, token: test-token
```

[docs/GUIDE.md](docs/GUIDE.md) has Docker, scanners, email and known limits.

## License

MIT
