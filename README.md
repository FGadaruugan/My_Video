# My Video Cloud

A single-owner, password-protected private video library built with Cloudflare Workers, R2, and D1.

## Free-tier design

- R2 stores the actual video objects in a private bucket.
- D1 stores only file metadata.
- Worker authenticates one owner using the `APP_PASSWORD` secret and signed, HttpOnly, Secure, SameSite=Strict session cookies.
- Video content is streamed through the authenticated Worker. Range requests are supported for browser playback.
- The starter app accepts videos up to 50 MB each.

Cloudflare's free R2 allowance is limited (currently 10 GB-month of Standard storage). This is not 200 GB free storage. Usage above free allowances may be billable. Do not enable paid usage unless you explicitly choose to.

## Setup

1. Create a Cloudflare account and open Workers & Pages.
2. Create an R2 bucket named `my-video-cloud`.
3. Create a D1 database named `my-video-cloud-db`.
4. In the D1 console, run the SQL in `schema.sql`.
5. Install Node.js on a computer, clone this repository, and run `npm install -D wrangler`.
6. Run `npx wrangler d1 list`, copy the D1 database ID into `wrangler.jsonc`.
7. Set Worker secrets:
   - `npx wrangler secret put APP_PASSWORD` (your private login password)
   - `npx wrangler secret put SESSION_SECRET` (use a long random secret, at least 32 characters)
8. Deploy with `npx wrangler deploy`.

The deploy command prints the private app's `workers.dev` URL. Open it and sign in using the APP_PASSWORD you configured.

## Important security notes

- Never put APP_PASSWORD or SESSION_SECRET in frontend code or commit them to GitHub.
- Keep the R2 bucket private; do not enable public access or expose an R2.dev URL.
- This starter is designed for one owner, not public multi-user registration.
- The app rejects uploads above 50 MB. Keep the R2 bucket and D1 database in the same Cloudflare account.
- Monitor R2 usage in Cloudflare. The app does not silently upgrade your plan.
