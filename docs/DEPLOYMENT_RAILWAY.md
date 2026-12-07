# Deploying LBSS to Railway

When hosting the **web app** (Next.js) on Railway, it must know the **API URL** so it can load teams, seasons, stats, games, etc. If this is not set, the site will load but show **no teams**, **no seasons**, and **no statistics** because every server-side API call will fail (the app defaults to `http://localhost:3002`, which does not exist on Railway’s servers).

## Required: Set `NEXT_PUBLIC_API_URL` on the Web Service

1. In the **Railway dashboard**, open the project and select the **web** service (the one that runs the Next.js app).
2. Go to **Variables** (or **Settings → Environment**).
3. Add:
   - **Name:** `NEXT_PUBLIC_API_URL`
   - **Value:** The public URL of your **API** service, e.g. `https://your-api-service.up.railway.app`  
     (No trailing slash. You find this in your API service’s Railway settings under “Public URL” or “Domains”.)
4. **Redeploy** the web service so the new variable is picked up.

After this, the web app will call your API correctly and teams, seasons, and statistics should appear (assuming the API and database are running and have data).

## Recommended: `INTERNAL_API_URL` on the Web service (reduces egress)

The browser loads data through `/api/proxy/...`, which calls the API from the web container. If that hop uses the **public** API URL, Railway bills **network egress twice** (API → web → browser).

1. In Railway, open the **API** service and copy its **private** URL (Settings → Networking → Private URL), e.g. `http://lbss-live.railway.internal:3002`.
2. On the **web** service, add:
   - **Name:** `INTERNAL_API_URL`
   - **Value:** that private URL (no trailing slash)
3. Redeploy the web service.

Server-side fetches and the API proxy will use the private network. **`NEXT_PUBLIC_API_URL`** stays the public API URL (used by the browser for WebSocket live scoring only).

## Optional: API service environment variables

On the **API** service in Railway, ensure at least:

- **`DATABASE_URL`** — PostgreSQL connection string (usually added by linking a PostgreSQL plugin).
- **`WEB_URL`** — Public URL of your web app (e.g. `https://your-web.up.railway.app`) so CORS allows the frontend.
- **`ADMIN_URL`** — Public URL of the admin app (if deployed separately).

Admin sessions are random IDs stored in Postgres, so no session secret is needed.

## Admin service

The admin app (`apps/admin/start.mjs`) serves the dashboard and forwards `/api` to the API so login cookies stay first-party. When both services are in the same Railway environment, set **`API_URL`** on the admin service to the API's **private** URL (for example `http://lbss-live.railway.internal:3002`). Browsers still use the admin's own `/api` URL; the private host is never sent to them. Use the public API URL only when the services cannot reach each other privately.

The live scoring page shows an OBS overlay link for the current game. It uses **`WEB_URL`** or **`VITE_WEB_URL`** on the admin service when that value is a public http(s) origin. A missing value, or a localhost value such as the local CORS default, is not used when the admin page itself is opened on the public admin host. The link then uses `https://lbssweb-production.up.railway.app`. The link uses `http://localhost:3000` only when the admin page is opened on localhost.

## OBS browser sources

All game links load one static scoreboard page. No overlay is generated or kept running per game on Railway. An open source checks a live game about every 1.5 seconds by default, checks pregame or suspended games every 30 seconds, and stops after showing the final score. Existing links still work for archived games. Use **Refresh cache of current page** in the OBS Browser Source properties if a game is corrected or reopened after going final.

## Bot / scraper protection

- **`/robots.txt`** tells well-behaved crawlers not to fetch `/api/` or duplicate `?from=` player URLs, and disallows AI/SEO crawlers entirely.
- **`apps/web/src/middleware.ts`** returns an empty 403 to known AI crawlers, SEO bots, and scripted HTTP clients.
- **Gzip + cache headers** on `/api/proxy` responses keep stats JSON small and avoid rebuilding it on repeat hits.
- Set a Railway **usage alert** and consider a hard limit (workspace → Usage). A hard limit can take the site offline, including during games.
- User-Agent blocking is not rate limiting and does not cover the public API hostname. If traffic spikes are a recurring cost, apply rate limits to public HTTP and WebSocket handshakes at the edge, with separate rules for live endpoints and authenticated admin traffic. First check real game-day request rates so a whole venue on one connection is not blocked.

## What to check in Railway

- Compare public egress, CPU, and request volume by service across comparable game days after deployment. Confirm both the web and admin servers use private networking for their API requests.
- Enable and test PostgreSQL backups or point-in-time recovery if available on the database plan. The admin JSON export is a manual, full-database download and is not a substitute for scheduled backups.

## Summary

| Service | Variable | Purpose |
|--------|----------|--------|
| **Web** | `NEXT_PUBLIC_API_URL` | **Required.** Public API URL (WebSocket + fallback). |
| **Web** | `INTERNAL_API_URL` | **Recommended.** Private API URL for SSR and `/api/proxy` (lower egress). |
| API | `DATABASE_URL` | PostgreSQL connection. |
| API | `WEB_URL` | CORS: allow requests from the web app. |
| API | `ADMIN_URL` | CORS: allow requests from the admin app. |
| **Admin** | `API_URL` | **Required.** Prefer the private API URL in the same Railway environment. |

Without `NEXT_PUBLIC_API_URL` on the web service, you will see “No teams registered yet”, empty season dropdowns, and no statistics even if the API and database are working.
