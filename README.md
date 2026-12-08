# Paperless Capture

Scan paper with your phone and send it to your
[Paperless-ngx](https://docs.paperless-ngx.com/) archive. Captures wait in an
outbox on the device if the phone is offline or the server is unavailable.

## Run it

Use Node.js 18 or newer. There are no packages to install.

```sh
cp .env.example .env
```

Set `PAPERLESS_URL` in `.env` to the address your server uses to reach
Paperless-ngx, then start Capture.

```sh
node server.js
```

Open `http://<this-machine>:8484` and enter your Paperless API token. Serve
Capture over HTTPS to open it offline, install it on a phone's home screen or
send files from the phone's Share menu. Use the same reverse proxy as
Paperless-ngx, or set `TLS_CERT` and `TLS_KEY`.

To try it without a Paperless archive, run the mock server and open
<http://localhost:8484> with token `test-token`.

```sh
node dev/dev.js
```

The [setup guide](docs/GUIDE.md) covers Docker, scanners, email and known limits.

## Scan, name and find

- Photograph pages or add files with the picker, drag-and-drop or the phone's
  Share menu. Capture finds the sheet in the photo, straightens it and cleans
  it up. You can drag the corners with a magnifier if it gets one wrong. It
  flags blurry, dark, cut-off or blank pages and can leave out blank backs.
- Type a name at the top of the scan screen while you add pages. A stack split
  into several documents gets a name field for each one.
- Clean scans can keep a colour copy of each page inside the same PDF, so the
  archive has both the readable black-and-white version and the original look.
- Scan a stack with blank sheets between documents. For double-sided stacks,
  scan the fronts first and the backs second to interleave the pages.
- The outbox retries until Paperless confirms the upload. Checksums catch exact
  duplicates, and page fingerprints help spot re-scans.
- Tap any document to see its pages and switch between the scan and the
  colour copy. From there you can share or download it, or edit its name,
  date, sender, type and tags. Paperless runs OCR, so search finds documents
  by any word on the page.

## Where the data goes

Image processing, PDF assembly and text parsing happen on the device. The
browser stores the Paperless API token. It talks to the Capture server, which
forwards `/api/*` requests to the Paperless address you configured. Capture
uses no external services, CDNs or analytics.

[MIT](LICENSE).
