# Paperless Capture

Paperless Capture is a web app, built for phones, that gets paper documents into a [Paperless-ngx](https://docs.paperless-ngx.com/) archive with as little effort as possible.

## What it does

| Feature | What it does |
| --- | --- |
| Capture | Opens the camera and crops, straightens and cleans up each photo on the device. PDFs and other files can be added from the picker, by drag-and-drop or from the phone's Share menu. |
| Checks | Flags blurry, dark, cut-off and blank pages. Blank backs are dropped. |
| Batches | Splits a stack at blank sheets. You can also scan the fronts and then the backs, and it interleaves them. |
| Outbox | Keeps captures on the phone until Paperless confirms them. If the phone is offline or the server is down, it retries on its own. |
| Duplicates | Catches duplicates by checksum before upload, and catches re-scans by page fingerprint. |
| Review | Once Paperless reads the text, suggests the sender, type, tags, amount, due date and a title in your house style. You can file it with one tap. |
| Follow-ups | Lets you mark a document Pay, Reply, Renewal, Warranty or Tax with a date. *Coming up* lists what's due. |
| Find | Runs a full-text search across the archive. |

## Privacy

Image work, PDF building and text parsing run on the device. The page talks only to its own server, and the server forwards only `/api/*` to your Paperless. It doesn't use any third-party services, CDNs or analytics. The API token stays in the browser.

## Run

Needs Node 18+. It has no dependencies, so there's no `npm install` step.

```bash
cp .env.example .env    # set PAPERLESS_URL
node server.js
```

Open `http://<this-machine>:8484` and paste your Paperless API token.

On a phone, HTTPS is needed to launch offline, install to the home screen and use Share to Capture. Put it behind the same reverse proxy as Paperless, or set `TLS_CERT` and `TLS_KEY`.

To try it without an archive, run the mock server:

```bash
node dev/dev.js    # mock Paperless + the app on http://localhost:8484, token: test-token
```

[docs/GUIDE.md](docs/GUIDE.md) has Docker, scanners, email and known limits.

## License

MIT
