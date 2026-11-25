# Paperless Capture guide

Scan → save → done. A small web app (it works on phones and desktops, and you can install it to the home screen) that gets paper and files into your **Paperless-ngx** archive with as little effort as possible.

## What it does

- **Capture.** It opens the phone camera directly. Each photo is cropped to the sheet, straightened and cleaned up (shadows and uneven light removed) on your device. You can also add PDFs and other files from the picker, by drag-and-drop, by pasting, or from the phone's Share menu.
- **Checks before saving.** Pages that look blurry, too dark, cut off or blank are flagged. Blank pages (such as empty backs) are left out automatically.
- **Multi-page documents.** You can reorder pages (arrows or drag), rotate them, adjust the corners, retake or remove a page, and pick a look (clean scan, colour or original).
- **Batch mode.** Choose one document, *split at blank sheets* (put a blank page between documents in the stack) or *each page separate*. *Interleave backs* handles double-sided stacks scanned all fronts first, then the flipped stack.
- **Outbox.** Every capture stays on the device until Paperless has finished processing it and returned a document id. Only then is the local copy removed. If you're offline or the server is down, it retries automatically with backoff, and you can see what's waiting.
- **Duplicates.** An exact file that's already in the archive is detected by checksum before upload. A re-scan of the same sheet is detected with a page fingerprint, and the app asks you before saving it.
- **Review.** Once Paperless has read the text, the document shows up under *Needs review* with suggestions:
  - Paperless's own matching and classifier for sender, type, tags and dates. It learns from your archive.
  - How you filed earlier documents from the same sender (their usual type and tags).
  - Amount and due date found in the text.
  - A title in your house style (default `{sender} {type} {month}`, e.g. *City Power Bill 2026-11*).

  If everything looks right, one tap files it. Filing also removes Paperless's inbox tag. Documents that reach Paperless some other way (scanner consume folder, email rules) appear under *Needs review* too, as long as they carry an inbox tag.
- **Follow-ups.** You can mark a document *Needs action* (Pay, Reply, Renewal, Warranty, Tax, To do) with a date, and *Important*. These are stored in Paperless as tags plus the custom fields *Due date*, *Amount* and *Action*, which the app creates the first time they're needed. *Coming up* lists them with overdue and due-soon highlighting. *Done* clears them. Optionally, the app shows a notification for due items when you open it.
- **Find.** Full-text search across your whole archive. Tap any result to fix its details.

## Privacy

- Image processing, PDF building, duplicate checks and text parsing all run on your device.
- The page can talk **only** to its own server (enforced by Content-Security-Policy), and the server forwards **only** `/api/*` requests to the one `PAPERLESS_URL` you configure. No third-party services, CDNs or analytics.
- Your API token is stored only in the browser on each device. The server holds no secrets and stores no documents.
- Pending captures sit in the browser's IndexedDB (with persistent storage requested) until the archive confirms them.

## Run it

Requires Node 18+ and no `npm install`.

```bash
cp .env.example .env    # then set PAPERLESS_URL
node server.js
```

Open `http://<this-machine>:8484`, paste your Paperless API token (in Paperless: profile menu → *My Profile* → *API Auth Token*), and you're set.

**On a phone, use HTTPS.** The camera, the outbox and review all work over plain HTTP on your LAN. But *offline launch*, *Install to home screen* and *Share to Capture* need HTTPS. The easiest way is to serve it behind the same reverse proxy as Paperless (e.g. `capture.yourdomain`), or set `TLS_CERT`/`TLS_KEY`.

Docker, if you prefer:

```bash
docker run -d --name paperless-capture -p 8484:8484 -e PAPERLESS_URL=http://paperless:8000 -v "$PWD:/app" -w /app node:22-alpine node server.js
```

### Try it without a real archive

```bash
node dev/dev.js
```

This starts a mock Paperless (token `test-token`) and the app on <http://localhost:8484>. `curl -X POST localhost:8999/__down` and `/__up` simulate an outage.

## Scanners and email

- **Flatbed/ADF scanners:** the simplest route is scan-to-folder into Paperless's consume directory. The documents then appear under *Needs review*. You can also add the scanner's PDFs with *Files*. For mixed stacks through an ADF, Paperless's barcode separator pages (`PAPERLESS_CONSUMER_ENABLE_BARCODES`) do the splitting server-side.
- **Email attachments:** forward or share them to the app, or set up Paperless mail rules so they arrive automatically and show up for review.

## Known limits

- Edge detection looks for a bright sheet on a darker surface. On a white table it falls back to the whole photo; drag the corners in that case.
- Imported PDFs are uploaded as they are. Splitting a multi-document PDF is left to Paperless (barcodes) or done before import.
- Reminders show when you open the app. There are no background push notifications, because that would need an external push service.
