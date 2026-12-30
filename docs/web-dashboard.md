# Web dashboard

Trafficbot's management UI is a React single-page app built into `web/dist` and served by the controller on loopback. The same process exposes the authenticated Control API used by the UI and by automation. Nothing is published outside `127.0.0.1`.

## Prerequisites

- Node.js 22 or later
- A running Redis instance reachable through `REDIS_URL` (default `redis://127.0.0.1:6379`)
- Chrome installed for execution workers (only needed when running traffic)

## Install and build

From the repository root:

```bash
npm ci
npm run build
npm --prefix web ci
npm run build:web
```

`npm run build:web` runs `npm --prefix web run build` and writes the static assets to `web/dist`. If `web/` has not been merged into your branch yet, the controller still starts and returns a short build-instruction message on non-API routes.

## Run the dashboard

Start Redis, then start the controller:

```bash
npm run controller
```

Or rebuild the backend and start it in one step:

```bash
npm run dashboard
```

Open `http://127.0.0.1:4782`. Override the port with `CONTROL_PORT` if needed, for example `CONTROL_PORT=4783 npm run controller`.

On first start the controller creates the bearer token at:

- Windows: `%USERPROFILE%\.trafficbot\control-token`
- macOS/Linux: `~/.trafficbot/control-token`

Paste that token into the dashboard login screen. The UI stores it locally and sends `Authorization: Bearer <token>` with every `/api/*` request. Do not share the token or commit it. `TRAFFICBOT_CONTROL_DIR` overrides the token directory.

## Serve behavior

- `GET /` and other non-API paths serve files from `web/dist` when present.
- Unknown non-API paths fall back to `web/dist/index.html` so client-side routes reload correctly.
- Missing `web/dist/index.html` returns HTTP 503 with the build command to run.
- Every `/api/*` route still requires the bearer token, except worker enrollment which validates its own single-use token.
- Requests with non-loopback `Host` headers, foreign `Origin` headers, or non-loopback peer addresses are rejected.
- WebSocket telemetry is available at `ws://127.0.0.1:<port>/events` using subprotocol `trafficbot` and the controller token as the second protocol entry.

## Origins and CORS

The controller accepts same-dashboard origins built from `CONTROL_PORT` (default `4782`): `http://localhost:<port>` and `http://127.0.0.1:<port>`. It also accepts the Vite dev server origins `http://localhost:5173` and `http://127.0.0.1:5173`, whose `/api` and `/events` requests proxy to `http://127.0.0.1:4782` (see `web/vite.config.ts`). For another local tool or port, add its explicit origin through a comma-separated `CONTROL_WEB_ORIGINS` environment variable, for example:

```bash
CONTROL_WEB_ORIGINS=http://127.0.0.1:5174 npm run controller
```

Only explicit `http(s)://` origins are accepted; wildcard entries are ignored. The dashboard uses same-origin requests in production on port `4782`, so no override is needed there.

## Run workers

Start at least one execution worker separately from the controller:

```bash
npm run worker
```

On Windows, use `npm run worker:windows` or set `BOT_ROLE=worker` and `WORKER_PLATFORM=windows` with your environment as needed. Workers share the controller's `REDIS_URL`. Once a worker is online, campaigns, schedules and manual sessions submitted from the dashboard are dispatched and executed by workers, with live status over the WebSocket feed.

## Dashboard sections

The web dashboard covers the controller API surface:

- **Overview / Dashboard**: live snapshot, system health, queue counts, active sessions and activity chart.
- **Campaigns**: create, edit, run now, pause, resume and delete multi-target campaigns with shared concurrency limits and proxy pool selection.
- **Schedules**: cron-based schedules and target rotation.
- **Proxies**: proxy pools, endpoints, health and capacity without exposing passwords.
- **Profiles**: persistent browser profiles and compatibility details.
- **Sessions**: execution timeline, attempt history, failure summaries and on-demand failure screenshots, plus manual session submission.
- **Workers**: online workers, versions, compatibility, drain/disable actions and enrollment tokens.
- **Fleet**: rolling worker update status and reconciliation.
- **Logs**: controller and curated worker execution logs with search and severity filters.
- **Metrics**: controller and queue telemetry.
- **Settings**: editable controller settings persisted in the local settings store.

## API notes

All endpoints are under `http://127.0.0.1:<port>/api/`:

`/api/snapshot`, `/api/system`, `/api/workers*`, `/api/sessions*`, `/api/queues*`, `/api/campaigns*`, `/api/schedules*`, `/api/proxies*`, `/api/profiles*`, `/api/fleet*`, `/api/metrics`, `/api/logs`, `/api/settings`, `/api/releases/latest`, `/api/engine/shutdown`.

Example:

```bash
TOKEN=$(cat ~/.trafficbot/control-token)
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:4782/api/system
```

Responses exclude proxy passwords, tokens and raw target query strings.

## Verification

```bash
npm run build
npm run lint
npm run check:artifacts
RUN_CONTROL_TESTS=1 npx jest --runInBand ControlServer.test.ts
```

The ControlServer tests cover bearer authentication, loopback/DNS-rebinding checks, allowed dashboard origins, static file serving, SPA fallback and the missing-build message. Run them against a disposable Redis database when controller integration paths require Redis; never use production data.
