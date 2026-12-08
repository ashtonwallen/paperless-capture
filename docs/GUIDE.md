# Paperless Capture guide

A small web app for phones and desktops (you can install it to the home screen) that scans paper and files into your **Paperless-ngx** archive, where it is backed up and searchable.

## What it does

- **Capture.** It opens the phone camera directly. Each photo is cropped to the sheet, straightened and cleaned up (shadows and uneven light removed) on your device. If the crop is off, open the page and drag the corners; a magnifier shows the spot under your finger. You can also add PDFs and other files from the picker, by drag-and-drop, by pasting, or from the phone's Share menu.
- **Checks before saving.** Pages that look blurry, too dark, cut off or blank are flagged. Blank pages (such as empty backs) are left out automatically.
- **Naming.** The scan screen has a name field at the top, so you can name the document while you add pages. If the stack is split into several documents, each gets its own name field. Anything you leave unnamed shows up under *Unnamed* on the home screen.
- **Colour copies.** With *Clean scan*, the app also stores a colour copy of each page inside the same PDF (Settings → *Keep a colour copy of clean-scanned pages*). Paperless reads and indexes the clean pages; the viewer can switch to the colour ones. It makes each file about twice as big.
- **Multi-page documents.** You can reorder pages (arrows or drag), rotate them, adjust the corners, retake or remove a page, and pick a look (clean scan, colour or original).
- **Batch mode.** Choose one document, *split at blank sheets* (put a blank page between documents in the stack) or *each page separate*. *Interleave backs* handles double-sided stacks scanned all fronts first, then the flipped stack.
- **Outbox.** Every capture stays on the device until Paperless has finished processing it and returned a document id. Only then is the local copy removed. If you're offline or the server is down, it retries automatically with backoff, and you can see what's waiting.
- **Duplicates.** An exact file that's already in the archive is detected by checksum before upload. A re-scan of the same sheet is detected with a page fingerprint, and the app asks you before saving it.
- **Viewer and details.** Tap a document to see its pages. Documents saved with colour copies have a *Scan / Colour* switch. *Share* (on phones) and *Download* send what's on screen: the archived PDF with its text layer, or the colour pages as JPEGs. The pencil button edits the name, date, sender, type, tags and notes; Paperless's suggestions for sender, type, tags and dates show up there too. Documents that reach Paperless some other way (scanner consume folder, email rules) appear under *Unnamed* while they carry an inbox tag; naming one removes the tag.
- **Search.** Full-text search across your whole archive. Tap any result to open it.

## Privacy

- Image processing, PDF building and duplicate checks all run on your device. The viewer uses a bundled copy of pdf.js (Apache-2.0, in `public/vendor/pdfjs`).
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

**On a phone, use HTTPS.** The camera, the outbox and the viewer all work over plain HTTP on your LAN. But *offline launch*, *Install to home screen* and *Share to Capture* need HTTPS. The easiest way is to serve it behind the same reverse proxy as Paperless (e.g. `capture.yourdomain`), or set `TLS_CERT`/`TLS_KEY`.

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

- **Flatbed/ADF scanners:** the simplest route is scan-to-folder into Paperless's consume directory. The documents then appear under *Unnamed*. You can also add the scanner's PDFs with *Files*. For mixed stacks through an ADF, Paperless's barcode separator pages (`PAPERLESS_CONSUMER_ENABLE_BARCODES`) do the splitting server-side.
- **Email attachments:** forward or share them to the app, or set up Paperless mail rules so they arrive automatically.

## Known limits

- Edge detection works best with the whole sheet in frame and some contrast with the surface. A white page on a white table, or a page partly covered by something else, may need the corners dragged by hand.
- Imported PDFs are uploaded as they are. Splitting a multi-document PDF is left to Paperless (barcodes) or done before import.
