# Web dashboard

Trafficbot's management UI is a React single-page app built into `web/dist` and served by the controller on loopback. The same process exposes the authenticated Control API used by the UI and by automation. Nothing is published outside `127.0.0.1`.

## Prerequisites

- Node.js 22 or later
- Redis reachable through `REDIS_URL` (default `redis://127.0.0.1:6379`). If it is not running yet and the URL is loopback, the controller can start a local `redis-server` automatically.
- Chrome or Edge installed for execution workers (only needed when running traffic)

## One-command start

From the repository root, install dependencies once and run the dashboard launcher:

```bash
npm ci
npm run dashboard
```

`scripts/start-dashboard.cjs` checks for the build outputs and only does what is missing: `npm run build` when `dist/controller.js` is absent, `npm --prefix web ci` when `web/node_modules` is absent and `npm --prefix web run build` when `web/dist/index.html` is absent. It then runs `dist/controller.js --open` with inherited stdio and these defaults (all overridable): `AUTO_START_REDIS=true`, `AUTO_WORKER=true`, `AUTO_IMPORT_PROXIES=true`, `AUTO_OPEN_BROWSER=true`. `npm run go`, `npm run start:local` and `npm run up` are aliases. `npm run controller` still runs the raw controller directly, and `npm run build` / `npm run build:web` remain available for explicit rebuilds.

No token entry or second terminal is required: Redis, local worker, proxy import and browser launch are controller-managed as described below.

## Controller local automation

All automatic services can be toggled with environment variables; defaults apply whenever the controller starts (`npm run dashboard` or `npm run controller`):

| Variable | Default | Effect |
| --- | --- | --- |
| `AUTO_START_REDIS` | `true` | When `REDIS_URL` is an unreachable loopback `redis://` URL, start a local Redis. |
| `AUTO_WORKER` | `true` | Supervise one local execution worker as a controller child process. |
| `AUTO_IMPORT_PROXIES` | `true` | Import a local proxy list into the proxy store at startup. |
| `AUTO_OPEN_BROWSER` | `false` (launcher passes `--open`, making it `true`) | Open the dashboard with `cmd /c start` (Windows), `open` (macOS) or `xdg-open` (Linux) once `web/dist/index.html` exists. |
| `AUTO_WORKER_CAPACITY` | `2` | `MAX_SESSIONS` / capacity for the supervised local worker. |
| `PROXY_IMPORT_FILE` | — | Explicit proxy list file (wins even when missing, without fallback). Otherwise the first existing of `%USERPROFILE%\Desktop\proxy.txt`, OneDrive-redirected Desktop (`%OneDrive%`, else `%USERPROFILE%\OneDrive`, then `OneDriveConsumer`/`OneDriveCommercial` Desktop) is used. |
| `REDIS_SERVER_PATH` | — | Explicit `redis-server` executable path before PATH/portable discovery. |

- **Redis:** the controller probes Redis first. If unreachable, `AUTO_START_REDIS` is enabled and the URL is loopback without credentials, it finds `redis-server` via `REDIS_SERVER_PATH`, `PATH`, or `%USERPROFILE%\tools\redis\*\redis-server.exe` (`~/tools/redis/*/redis-server`). It spawns it detached/hidden with `--bind 127.0.0.1 --port <REDIS_URL port> --save "" --appendonly no --protected-mode yes`, waits up to about 5 seconds for `PING`, sets `redisManaged=true` when it started the server, and leaves it running when the controller stops. Failures log a warning and the controller keeps retrying the Redis connection every 5 seconds. External/remote Redis is never spawned or stopped.
- **Local worker:** the controller spawns `process.execPath dist/main.js` with `BOT_ROLE=worker`, mapped `WORKER_PLATFORM` (`win32`→`windows`, `darwin`→`macos`, `linux`→`linux`), the resolved `REDIS_URL`, `MAX_SESSIONS=<AUTO_WORKER_CAPACITY>` and `CONTROL_API_ENABLED=false`. The worker registers through the existing Redis heartbeat (`traffic:workers:<hostname-pid>`), so no controller token is passed. Its stdout/stderr lines are forwarded to the controller logger as `[local-worker] ...`. Unexpected exits restart with backoff 1s, 2s, 5s, 10s, 20s, 30s and increment `restarts`; controller shutdown stops the child (and clears its heartbeat key) without restarting. Set `AUTO_WORKER=false` when running external workers manually (`npm run worker` works on Windows too).
- **Proxy import:** when `AUTO_IMPORT_PROXIES` is enabled, the controller reads `PROXY_IMPORT_FILE` if set (no fallback when an explicit path is missing), otherwise probes `%USERPROFILE%\Desktop\proxy.txt`, then OneDrive-redirected Desktop locations (`%OneDrive%\Desktop\proxy.txt`, else `%USERPROFILE%\OneDrive\Desktop\proxy.txt`, plus `OneDriveConsumer`/`OneDriveCommercial` when set) and uses the first existing file. Parsing uses the server `parseProxyList` (`host:port`, `host:port:user:pass`, `user:pass@host:port`, scheme forms; BOM/comments supported). Invalid lines, in-file duplicates and proxies already in the store are skipped, so repeated imports are idempotent. Added records use `name: "default"`, `enabled: true`, `status: "unknown"`. Only aggregate counts and the file path are logged; credentials are never logged or returned.
- **Browser:** `--open` or `AUTO_OPEN_BROWSER=true` opens `http://127.0.0.1:<CONTROL_PORT>/` only when `web/dist/index.html` exists. An explicit `AUTO_OPEN_BROWSER=false` disables it even though the launcher passes `--open`.

### Automation API contract

`GET /api/system` and `GET /api/snapshot` keep all existing fields and add an optional `system.automation` block (also broadcast in snapshot events):

```json
{
  "autoRedis": true,
  "redisManaged": true,
  "autoWorker": true,
  "localWorker": {
    "enabled": true, "running": true, "pid": 12345, "restarts": 0, "capacity": 2, "lastExitCode": null
  },
  "proxyImport": {
    "enabled": true, "file": "C:\\Users\\me\\Desktop\\proxy.txt", "imported": 120, "skipped": 3, "total": 123, "at": "2026-12-30T12:00:00.000Z"
  },
  "browserOpen": true
}
```

`POST /api/proxies/import-local` uses the normal Bearer/cookie auth. Body `{ "file": "<local path>" }` imports that local file; an empty body or omitted `file` discovers `PROXY_IMPORT_FILE` / Desktop `proxy.txt`. Only regular local files are accepted (URLs, UNC paths, directories and files larger than the `MAX_PROXY_LIST_BYTES` 10 MB limit are rejected with 400/404). Error responses are JSON with both `error` and `detail` strings; a missing default file returns 404 so the dashboard can fall back to manual paste. Response: `{ "imported": number, "skipped": number, "total": number, "source": string }` where `total` counts candidate lines and `skipped = total - imported` (invalid lines, duplicates and proxies already stored). Passwords are never included in responses or logs.

`POST /api/automation/auto-worker` is an optional authenticated runtime switch used by the dashboard when `AUTO_WORKER` was off: body `{ "enabled": true|false }` starts or pauses the supervised local worker immediately and returns `{ "enabled": boolean }`; invalid bodies return 400 with `detail`, unavailable runtime returns 404, and errors return 503. Existing worker updates are broadcast through the normal snapshot and `worker.updated`/`worker.offline` WebSocket events.

### Manual start and login behavior

To run without the launcher, start the controller directly with `npm run controller` (or `node dist/controller.js --open`); the same automation defaults apply. Open `http://127.0.0.1:4782` and the dashboard connects automatically — no token copy/paste is needed. Override the port with `CONTROL_PORT` if needed, for example `CONTROL_PORT=4783 npm run controller`.

When the browser loads the dashboard HTML (`GET /` or an SPA route) from loopback, the controller issues an `HttpOnly; SameSite=Strict; Path=/` session cookie named `tb_control`. The dashboard uses `fetch(..., { credentials: 'include' })` and the WebSocket handshake automatically sends that cookie; the cookie is never readable from JavaScript. If the browser cannot use the cookie session (for example the cookie is missing or rejected), the dashboard falls back to an optional manual token form.

On first start the controller still creates the control token file:

- Windows: `%USERPROFILE%\.trafficbot\control-token`
- macOS/Linux: `~/.trafficbot/control-token`

That token remains for automation and API clients that send `Authorization: Bearer <token>`. The dashboard does not require it for normal browser use. Do not share the token or commit it. `TRAFFICBOT_CONTROL_DIR` overrides the token directory.

## Serve behavior

- `GET /` and other non-API paths serve files from `web/dist` when present.
- Loading dashboard HTML (`index.html`, including SPA fallback routes) from a valid loopback request sets the `tb_control` session cookie. Static assets do not set the cookie.
- Unknown non-API paths fall back to `web/dist/index.html` so client-side routes reload correctly.
- Missing `web/dist/index.html` returns HTTP 503 with the build command to run.
- Every `/api/*` route requires either the session cookie or the previous `Authorization: Bearer <token>` header; worker enrollment still validates its own single-use token.
- Requests with non-loopback `Host` headers, foreign `Origin` headers, or non-loopback peer addresses are rejected before any cookie is set or API handler runs. Mutating requests with a foreign `Origin` remain blocked even when a valid cookie is present.
- WebSocket telemetry is available at `ws://127.0.0.1:<port>/events` using subprotocol `trafficbot`; it authenticates with the session cookie or the token as the second protocol entry.

## Origins and CORS

The controller accepts same-dashboard origins built from `CONTROL_PORT` (default `4782`): `http://localhost:<port>` and `http://127.0.0.1:<port>`. It also accepts the Vite dev server origins `http://localhost:5173` and `http://127.0.0.1:5173`, whose `/api` and `/events` requests proxy to `http://127.0.0.1:4782` (see `web/vite.config.ts`). For another local tool or port, add its explicit origin through a comma-separated `CONTROL_WEB_ORIGINS` environment variable, for example:

```bash
CONTROL_WEB_ORIGINS=http://127.0.0.1:5174 npm run controller
```

Only explicit `http(s)://` origins are accepted; wildcard entries are ignored. The dashboard uses same-origin requests in production on port `4782`, so no override is needed there.

## Run workers

With the default `AUTO_WORKER=true` the controller starts and supervises a local worker for you, so no second terminal is needed. To run workers externally instead, set `AUTO_WORKER=false` and start one manually:

```bash
npm run worker
```

The cross-platform wrapper sets `BOT_ROLE=worker` and supports Windows cmd/PowerShell; `npm run worker:windows` explicitly advertises the Windows platform, and `node dist/main.js --role worker` works directly too. Enrolled workers load `role: "worker"` from their config, and standalone `trafficbot-worker-*` binaries default to the worker role so they never enqueue phantom sessions. Workers share the controller's `REDIS_URL` and register through the Redis heartbeat. Once a worker is online, campaigns, schedules and manual sessions submitted from the dashboard are dispatched and executed by workers, with live status over the WebSocket feed. If no compatible worker is online, session submission returns a conflict instead of routing the job to an unusable default queue.

## Dashboard sections

The web dashboard covers the controller API surface:

- **Overview / Dashboard**: live snapshot, system health, queue counts, active sessions and activity chart.
- **Campaigns**: create, edit, run now, pause, resume and delete multi-target campaigns with shared concurrency limits and proxy pool selection. Large pools use `proxyMode: "pool"` with `proxySelection: "all-enabled"` (Quick Start always does this): the request carries no proxy IDs, creation/start only checks that at least one enabled, available proxy exists, and each dispatch selects a rotating batch of up to 100 eligible proxies for the job. Existing `proxyIds` payloads remain supported (max 100) with `proxySelection: "ids"` as the default. JSON request bodies are limited to 1 MB and oversized/malformed bodies return JSON with `error` and `detail`.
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

Responses exclude proxy passwords, tokens and raw target query strings. Browser clients on loopback can rely on the `tb_control` cookie issued by loading the dashboard; scripts and non-browser clients should use the Bearer token as shown above (or obtain the cookie from a loopback `GET /`).

## Verification

```bash
npm run build
npm run lint
npm run check:artifacts
RUN_CONTROL_TESTS=1 npx jest --runInBand ControlServer.test.ts
```

The ControlServer tests cover bearer authentication, loopback/DNS-rebinding checks, allowed dashboard origins, static file serving, SPA fallback and the missing-build message. Run them against a disposable Redis database when controller integration paths require Redis; never use production data.
