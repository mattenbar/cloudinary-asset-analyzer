# Cloudinary Media Delivery Analyzer

Free static demo that scans a public webpage for image and video assets, classifies Cloudinary vs non-Cloudinary delivery, analyzes transformations, suggests optimizations, and compares **original / current / optimized** file sizes on demand.

Hosted as static files on **GitHub Pages** — no backend, no paid services, no Cloudinary API keys.

## Open locally

```bash
npm test
npm run serve
```

Then open [http://localhost:8080](http://localhost:8080).

## What it does

1. Fetches page content through [Jina Reader](https://r.jina.ai/) (browser CORS workaround).
2. Extracts media from `img`, `picture`/`srcset`, lazy-load attributes, `video`/`poster`, Open Graph tags, and inline CSS `url(...)`.
3. Classifies each asset as Cloudinary, custom Cloudinary origin (path / CNAME heuristics), or not Cloudinary.
4. **Lists Cloudinary and custom-origin assets only**, while still showing a **Not Cloudinary** count in the summary.
5. Parses transformation tokens and explains recommendations with **why** + **what to do**.
6. Opens **More details** to measure bytes for:
   - **Original** — delivery URL with transformations removed
   - **Current** — the URL used on the page
   - **Optimized** — suggested delivery URL
7. Exports the filtered listed-asset set as JSON or CSV.

## Shareable links

`?scan=<page-url>` prefills and runs a scan.

## Notes

- Unofficial community demo — not an official Cloudinary product.
- Do not scan private or confidential pages; HTML is retrieved via Jina Reader.
- Jina may rate-limit (HTTP 429) or block some sites — wait and retry.
- Signed / private Cloudinary URLs are analyzed but not rewritten.
- Byte measurements run when you open More details and can be unavailable when CORS or remote hosts block the browser.

## Deploy

Push to `main` with GitHub Pages enabled for GitHub Actions. The `Deploy GitHub Pages` workflow publishes the repo root.
