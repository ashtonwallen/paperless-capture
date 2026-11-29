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

## Capture and file

- Photograph pages or add files with the picker, drag-and-drop or the phone's
  Share menu. Capture crops, straightens and cleans up images, flags blurry,
  dark, cut-off or blank pages and can leave out blank backs.
- Scan a stack with blank sheets between documents. For double-sided stacks,
  scan the fronts first and the backs second to interleave the pages.
- The outbox retries until Paperless confirms the upload. Checksums catch exact
  duplicates, and page fingerprints help spot re-scans.
- After Paperless runs OCR, review suggested correspondents, types, tags,
  amounts and due dates. Capture also proposes a title using the sender,
  type and month by default. File the document from the review screen.
- Use **Coming up** to track documents you marked Pay, Reply, Renewal,
  Warranty or Tax. Use full-text search to find documents in the archive.

## Where the data goes

Image processing, PDF assembly and text parsing happen on the device. The
browser stores the Paperless API token. It talks to the Capture server, which
forwards `/api/*` requests to the Paperless address you configured. Capture
uses no external services, CDNs or analytics.

[MIT](LICENSE).
