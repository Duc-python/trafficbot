# Báo cáo QA/E2E độc lập — Smart dashboard automation (`feat/smart-core`)

- **Ngày test:** 2026-12-30 (giờ local Windows)
- **Worktree:** `tb-smart-qa` (nhánh `docs/smart-qa`), base `origin/feat/smart-core` @ `25426f8` (khớp `HEAD` sau `git fetch`)
- **Môi trường:** Windows, Node `v24.19.0`, npm `11.17.0`, Chrome hệ thống `C:\Program Files\Google\Chrome\Application\chrome.exe`
- **Cô lập:** `CONTROL_PORT=4792`, `REDIS_URL=redis://127.0.0.1:6392`, `TRAFFICBOT_CONTROL_DIR=...\Temp\opencode\smart-qa\control`, `SESSIONS_DATA_DIR=...\Temp\opencode\smart-qa\sessions`, `PROXY_IMPORT_FILE=...\Temp\opencode\smart-qa\proxies.txt`, `AUTO_OPEN_BROWSER=false`, `AUTO_WORKER_CAPACITY=2`, `AUTO_WORKER=true`, `AUTO_START_REDIS=true`, `AUTO_IMPORT_PROXIES=true`, không set `BOT_ROLE`.
- **Không đụng owner:** không ghi vào `C:\Users\ducar\.trafficbot`, không gọi/FLUSH Redis `6379`, không gọi controller `4782`.

## Verdict tổng

**PASS** — Không phát hiện lỗi P0/P1. Toàn bộ luồng cold-start 1 lệnh → Redis local → worker tự spawn/đăng ký → auto import proxy → campaign thật trên mock server local → UI render → shutdown graceful đều hoạt động đúng.

Có **3 finding P2** (không chặn release, nên xử lý hoặc ghi nhận):
1. **P2-1:** Worker đã dừng/bị kill vẫn hiện `online` trong `/api/workers` và `counts.workers` tới ~30 giây (TTL heartbeat) trên Windows.
2. **P2-2:** `automation.proxyImport` trong `/api/system`/`/api/snapshot` chỉ phản ánh lần auto-import lúc khởi động, không cập nhật khi gọi `POST /api/proxies/import-local` thủ công.
3. **P2-3:** Log stdout của local worker (chứa URL đích/finalUrl/href) được pipe vào `/api/logs` và `dashboard.log` nguyên văn, có nguy cơ lộ query string của target.

---

## A. Static checks

| Hạng mục | Kết quả | Bằng chứng |
|---|---|---|
| `npm ci` | PASS | exit 0, ~9s (npm warn `allow-scripts` cho `libxmljs2`, `msgpackr-extract`, `puppeteer` postinstall — không chặn) |
| `npm --prefix web ci` | PASS | exit 0, ~8s, thêm 176 packages |
| `npm run build` | PASS | exit 0, ~5s |
| `npm run build:web` | PASS | exit 0, ~5s; Vite cảnh báo chunk chính `index-BGDAFENw.js` 826.55 kB (gzip 236.19 kB) > 500 kB — không chặn |
| `npm run lint` | PASS | exit 0 |
| `npm --prefix web run lint` | PASS (warning) | exit 0, 8 warning `react(set-state-in-effect)` / `exhaustive-deps` / `purity` / `only-export-components` ở `Settings.tsx:76`, `Proxies.tsx:29`, `Sessions.tsx:38`, `Logs.tsx:79,81`, `Schedules.tsx:68`, `Dashboard.tsx:137`, `Campaigns.tsx:39` |
| `npm --prefix web test -- --run` | PASS | 8 test files, **52/52 tests passed**, 5.60s |
| `npm run check:artifacts` | PASS | exit 0 |
| `RUN_CONTROL_TESTS=1 npx jest --runInBand ControlServer.test.ts` | PASS | **15/15 tests passed**, 5.766s |
| `npx jest --runInBand LocalServices.test.ts DashboardLauncher.test.ts` | PASS | 2 suites, **17/17 tests passed**, 3.919s |
| `npx jest --runInBand ProxyFilePool.test.ts ProxyAllocator.test.ts ProxyList.test.ts config.test.ts` | PASS | 5 suites (gồm `BrowserEngineConfig.test.ts` khớp pattern), **54 passed, 1 skipped**, 5.217s |

**Không chạy:** full backend suite `npm test -- --runInBand` (cần Redis disposable; các suite opt-in `test:browser`, `test:redis`, `test:campaigns`, `test:lifecycle`, `test:android` không chạy trong phạm vi này).

### A.2 Review diff & file trọng yếu

- Diff `origin/feat/web-dashboard..origin/feat/smart-core`: **42 files, +3762 / -207**; 4 commit (`cca6606`, `8de2460`, `6912c88`, `25426f8`).
- **Không còn refs runtime desktop/tauri** trong `src/`, `web/src/`, `scripts/`, `package.json`: chỉ còn comment/string nghĩa "desktop OS/browser", `Desktop/proxy.txt`, `DesktopProfilePersistenceStrategy`, `AndroidChromeDriver` metadata. PASS.
- **`LocalServices.ts`:** `parseLocalRedisUrl` chỉ nhận loopback `redis://`; từ chối URL có credentials; spawn Redis detached với `--bind 127.0.0.1 --save "" --appendonly no --protected-mode yes`; chờ ping tối đa 5s; `redisManaged=true` chỉ sau khi ping OK; Redis cố ý không bị stop khi controller tắt. PASS.
- **`WorkerSupervisor.ts`:** set `BOT_ROLE=worker`, `WORKER_PLATFORM`, `MAX_SESSIONS=capacity`, `CONTROL_API_ENABLED=false`; backoff `[1s,2s,5s,10s,20s,30s]`; pipe stdout/stderr vào logger với tiền tố `[local-worker]`, cắt 2000 ký tự, strip ANSI. PASS (trừ P2-1 và P2-3).
- **`ProxyImporter.ts`:** chặn URL/UNC/NUL/quá 1024 ký tự/file không phải regular file/quá size; dedupe theo `protocol|host|port|username` với cả file và store; import concurrency 16; lỗi từng record không abort; chỉ log counts + path, không log credentials. PASS.
- **`AutomationConfig.ts`:** parse flag boolean rõ ràng, capacity 1..1000 default 2, `AUTO_OPEN_BROWSER` explicit thắng `--open`. PASS.
- **`controller.ts`:** khởi động HTTP trước, sau đó `startRedis()` → `connect()` → `services.start(port)`; shutdown lưu `workerPid` trước khi stop, xoá key `traffic:workers:<hostname>-<pid>`, stop server, đóng queue, `process.exit(0)`. PASS.
- **`ControlServer.ts` / `ControlAuth.ts`:** kiểm tra loopback `remoteAddress` + `Host` (`127.0.0.1`/`localhost`) + `Origin`; `/api/*` yêu cầu Bearer hoặc cookie `tb_control`; cookie `HttpOnly; SameSite=Strict; Path=/`; token so sánh `timingSafeEqual`; static assets public trên loopback, `/api/workers/register` miễn auth nhưng cần enrollment token single-use; `/api/proxies` chỉ trả DTO sanitized (không username/password). PASS.
- **`web/src/App.tsx`, `services/control.ts`, `hooks/useControl.ts`:** tự động dùng cookie same-origin (không cần nhập token), fallback token localStorage; 401 → clear token → login screen; WebSocket dùng protocol `['trafficbot', token?]`, cookie fallback hoạt động. PASS.

---

## B. Cold E2E bằng 1 lệnh (cô lập)

### B.1 Khởi động
- Trước khi chạy: `4792`, `6392`, `3000`, `18082` đều không có listener; không có `redis-server` nào của test.
- Chạy nền `npm run dashboard` (env cô lập ở trên, log → `...\Temp\opencode\smart-qa\dashboard.log`).
- **HTTP sẵn sàng (`GET /` → 200) sau `1.17s`** (đã có sẵn `dist/` + `web/dist/` từ phần A; launcher bỏ qua bước build).
- Trong ~8s sau khởi động: `redis=ready`, `status=healthy`, `localWorker.running=true`, `workers=1`, proxy auto-import xong (`at=2026-12-30T14:47:08.076Z`). PASS.

### B.2 Redis/controller/auth/static
- Redis mới trên `127.0.0.1:6392`, PID `38184`, command line đúng: `redis-server.exe --bind 127.0.0.1 --port 6392 --save "" --appendonly no --protected-mode yes`. `/api/system.automation`: `autoRedis=true`, `redisManaged=true`. PASS.
- Controller listen `127.0.0.1:4792`, PID `14788`. PASS.
- `GET /` → `200 text/html`; asset JS → `200`; asset CSS → `200`; SPA route `GET /campaigns` → `200` trả `index.html` có `<div id="root">`. PASS.
- `Set-Cookie`: `tb_control=<redacted>; HttpOnly; SameSite=Strict; Path=/` (không có `Secure` — chấp nhận được vì chỉ HTTP loopback). PASS.
- Auth matrix `/api/system`: không auth → `401`; cookie → `200`; Bearer token đọc từ `TRAFFICBOT_CONTROL_DIR\control-token` → `200`; Bearer sai → `401`; `/api/proxies` không auth → `401`. PASS.
- Bảo vệ origin/host: `POST /api/automation/auto-worker` với `Origin: http://evil.example` (kèm cookie) → `403`; `GET /api/system` với `Host: evil.example` (kèm Bearer) → `403`; `Origin: http://127.0.0.1:4792` + body sai `{"enabled":"yes"}` → `400` JSON `{"error":"Invalid request: enabled boolean required","detail":"Body must be {\"enabled\": true|false}"}`. PASS.

### B.3 Automation object & worker đăng ký
- `/api/system` + `/api/snapshot` đều có `system.automation` đủ field: `autoRedis, redisManaged, autoWorker, localWorker{enabled,running,pid,restarts,capacity,lastExitCode}, proxyImport{enabled,file,imported,skipped,total,at}, browserOpen`.
- Lúc ổn định: `localWorker={enabled:true, running:true, pid:41540, restarts:0, capacity:2, lastExitCode:null}`; `counts={active:0, queued:0, workers:1, capacity:2, completedToday:0, failed:0}`.
- `/api/workers`: 1 worker `ZBOOK-41540`, `platform=windows`, `status=online`, `capacity=2`, `browsers=[chrome]`. PASS.
- Không có session "ma": `sessions=0` trên snapshot và `/api/sessions`; `active=0, queued=0`. PASS.

### B.4 Auto import proxy
- File test gồm: comment, 2 dòng hợp lệ unique (`127.0.0.1:19001:user1:pass1`, `127.0.0.1:19002:user2:pass2`), 1 dòng trùng, 1 dòng lỗi `bad-line-no-port`.
- Kết quả auto-import: `proxyImport={enabled:true, imported:2, skipped:2, total:4, file:...\proxies.txt, at:2026-12-30T14:47:08.076Z}`. PASS.
- `POST /api/proxies/import-local` body `{}` (cookie) → `200 {"imported":0,"skipped":4,"total":4,"source":"...\\proxies.txt"}` — idempotent. PASS.
- `{"file":"C:/nonexistent-proxy.txt"}` → `400 {"error":"Proxy file not found","detail":"Proxy file not found"}`; `{"file":"http://example.com/proxy.txt"}` → `400 {"error":"Proxy file must be a local file path","detail":"..."}`; `{"file":"...\\smart-qa"}` (directory) → `400 {"error":"Proxy file not found","detail":"..."}`; `{"file":"\\\\server\\share\\proxy.txt"}` → `400`; `{"file":42}` → `400 {"error":"Invalid proxy file path","detail":"file must be a local path string"}`. PASS.
  - *Ghi chú:* Lần thử đầu bằng PowerShell `curl.exe -d '{...}'` trả `400 {"error":"Invalid request"}` do PowerShell 5.1 làm mất dấu quote của JSON (body malformed → error handler chung của `express.json`). Kiểm tra lại bằng `fetch`/body JSON sạch cho thấy API trả đúng `error+detail`; **không phải bug**.
- `{"file":"...\\extra.txt"}` (1 dòng hợp lệ mới) → `200 {"imported":1,"skipped":0,"total":1,"source":"...\\extra.txt"}`; gọi lại lần 2 → `200 {"imported":0,"skipped":1,"total":1}`. PASS.
- `/api/proxies` (cookie): 3 proxy sau khi import thêm (`19001`, `19003`, `19002`), raw JSON 565 bytes; **không chứa** `pass1/pass2/pass3/user1/user2/user3/password`. Trên disk `sessions/proxies/*.json` có `passwordEncrypted`, không có plaintext password. PASS.

### B.5 Toggle auto-worker runtime
- `POST /api/automation/auto-worker {"enabled":false}` → `200 {"enabled":false}`; `localWorker.enabled=false`, `running=false`, `pid=null`. PASS.
- `POST /api/automation/auto-worker {"enabled":true}` → `200 {"enabled":true}`; `running=true`, PID mới `16116`, `restarts=0` (9ms sau request). PASS.
- **Ghi nhận P2-1:** sau khi disable, `counts.workers` vẫn là `1` (không giảm trong 15s chờ) do key worker cũ còn TTL 30s trên Windows; xem Finding P2-1.

### B.6 Tự phục hồi worker
- Kill PID `16116` (worker đang chạy) → sau **2.399s** supervisor spawn PID mới `14276`; `running=true`, `restarts=1`, `lastExitCode=1`; `active=0`, `queued=0`, `sessions=0` — không phát sinh session ma. PASS.
- **Ghi nhận P2-1:** ngay sau recovery snapshot có 2 worker `ZBOOK-41540` (stale từ lần disable) + `ZBOOK-14276` đều `online`, `counts.workers=2`, `capacity=4`; sau khi hết TTL 30s còn đúng 1 worker/capacity 2.

### B.7 Campaign thật với mock HTTP local
- Mock server Node HTTP `127.0.0.1:18082`, trả HTML có link nội bộ `/about`, log mọi request vào `mock-requests.log`.
- Tạo campaign qua `POST /api/campaigns` (payload giống Quick Start, `url/targets=http://127.0.0.1:18082/`, `concurrency=1`, `totalSessions=1`, `durationMinutes=0.1`, `intensity=low`, `behaviorModel=generic`, `persistent=false`, `proxyMode=direct`, `schedule.mode=immediate`) → `201`, id `86e7d7cf-d144-4c6a-9969-49c1c981ba4c`, status `draft`.
- `PATCH /api/campaigns/:id/status {"status":"active"}` → `200 {"status":"active"}`.
- Tiến trình: dispatch job lúc ~4.65s sau khi start; session `active` với worker `ZBOOK-14276`, `proxy=direct`, `platform=windows`; session `completed` lúc **10.825s** sau khi start.
- Kết quả cuối: campaign `status=completed`, `stats={totalQueued:1, totalCompleted:1, totalFailed:0}`; session `status=completed`, `startedAt=2026-12-30T14:50:24.519Z`, `finishedAt=2026-12-30T14:50:31.931Z`, `durationMs=7412`, `error=null`; system `counts={active:0, queued:0, completedToday:1, failed:0, workers:1, capacity:2}`.
- `/api/sessions` có 1 session `completed` đúng `campaignId`; `/api/logs` có log `service=worker` "Session completed and browser resources released." và log `[local-worker]` (ví dụ `Contextual click performed: "about" -> http://127.0.0.1:18082/about`, `Session completed successfully ... actualDurationMs 7240, finalUrl http://127.0.0.1:18082/about`).
- Mock server nhận **5 request** từ worker: `GET /`, `GET /favicon.ico`, `GET /about`, `GET /`, `GET /about` (UA Chrome, referer nội bộ `http://127.0.0.1:18082/`). Không có traffic ra ngoài loopback. PASS.
- `dashboard.log` dài 37,335 bytes, **0 warn, 0 error**, không chứa token hay password proxy; không bị "choke" khi pipe `[local-worker]`. PASS.

### B.8 Render UI thật bằng Chrome headless
- Lệnh: `chrome.exe --headless=new --disable-gpu --user-data-dir=<temp>\chrome-profile --virtual-time-budget=8000 --dump-dom http://127.0.0.1:4792/` (không dùng `--no-sandbox`).
- Kết quả: exit 0, 0.7s, DOM 76,073 bytes.
- `<title>Trafficbot Control Center</title>`; `<div id="root"><div class="shell">`; `<h1>Dashboard</h1>`; có `Quick Start`; có `data-testid="automation-card"`; có `Running · pid 14276`.
- **Không** phải màn hình login (`Kết nối Control Server` không xuất hiện); **không** còn alert `Redis is unavailable` / `Redis is starting automatically` khi hệ thống healthy. PASS.
- Giới hạn: chỉ kiểm tra render DOM sau khi app gọi API bằng cookie; chưa click thật các nút onboarding/import/toggle trong Chrome headless (các luồng này có unit test trong `web/src/**/*.test.tsx`, 52/52 pass).

### B.9 Shutdown & dọn dẹp
- `POST /api/engine/shutdown` (Bearer) → `202 {"status":"stopping"}`.
- HTTP `4792` ngừng nhận sau **0.31s**; controller PID `14788` thoát; worker child PID `14276` thoát; launcher chain `cmd 38376` → `node 23160` (start-dashboard) → controller đều thoát; không còn orphan.
- Redis test `6392` (PID `38184`) **vẫn sống**, `redis-cli -p 6392 ping` → `PONG` (đúng thiết kế detached). Kiểm tra `traffic:workers:*` sau shutdown: rỗng (controller đã xoá key của local worker). PASS.
- Dọn dẹp: kill đúng PID Redis `38184` listen `6392`, kill mock server PID `31616` listen `18082`; xác nhận không còn listener ở `6379/4782/4792/6392/18082/3000`; không còn process QA nào; không còn Chrome headless sót; xoá toàn bộ temp `...\Temp\opencode\smart-qa` (gồm control token, sessions, proxies, logs, mock, DOM). PASS.

---

## Findings

### P2-1 — Worker đã dừng/bị kill vẫn hiện `online` tới ~30s trên Windows

- **Mức độ:** P2 (đúng đắn hiển thị/capacity tạm thời; không tạo session ma, không ảnh hưởng execution).
- **Repro:**
  1. Cold start hệ thống, worker `pid=41540`, `counts.workers=1`.
  2. `POST /api/automation/auto-worker {"enabled":false}` → `running=false, pid=null`; chờ 15s, `GET /api/system` vẫn `counts.workers=1` (worker cũ vẫn `online` trong `/api/workers`).
  3. Bật lại, kill PID worker mới (`16116`); sau 2.4s worker mới `14276` online nhưng snapshot liệt kê **2 worker** `ZBOOK-41540` và `ZBOOK-14276` đều `online`, `counts.workers=2`, `capacity=4`; sau ~30s còn 1.
- **Nguyên nhân:**
  - `src/infrastructure/runtime/WorkerSupervisor.ts:193-210` (`stopChild`) dùng `child.kill('SIGTERM')`; trên Windows Node không chạy signal handler mà kill process ngay, nên `src/main.ts:91` (`process.once('SIGTERM', ...)`) và `WorkerRegistry.close()` (`src/infrastructure/worker/WorkerRegistry.ts:86-104`) không được gọi → key `traffic:workers:<hostname>-<pid>` không bị xoá, chỉ hết hạn theo TTL 30s (`WorkerRegistry.ts:11,52-60`).
  - `src/application/api/ControlState.ts:24,45-61` lấy toàn bộ worker từ Redis mà không lọc theo tuổi `heartbeatAt` / trạng thái process.
  - Controller shutdown có xoá key thủ công (`src/controller.ts:38-43`) nên shutdown sạch; nhưng pause/crash runtime thì không.
- **Đề xuất:**
  - Trong `WorkerSupervisor` khi child exit (hoặc trước khi kill) xoá key `traffic:workers:${os.hostname()}-${pid}` qua Redis, hoặc gửi lệnh shutdown graceful qua IPC/stdin để worker tự gọi `WorkerRegistry.close()` (đặc biệt trên Windows).
  - Lọc worker theo `heartbeatAt` trong `ControlState`/`WorkerRegistry.getAvailableWorkers` (ví dụ bỏ qua heartbeat quá 30s hoặc khi supervisor báo `running=false`).

### P2-2 — `automation.proxyImport` không cập nhật khi import thủ công qua API

- **Mức độ:** P2 (sai lệch trạng thái hiển thị; dữ liệu proxy thực tế đúng).
- **Repro:**
  1. Auto-import lúc boot: `automation.proxyImport={imported:2, skipped:2, total:4, file:...\proxies.txt}`.
  2. `POST /api/proxies/import-local {"file":"...\extra.txt"}` → `200 {imported:1, skipped:0, total:1}`; `/api/proxies` có 3 proxy.
  3. `GET /api/system` → `automation.proxyImport` vẫn `{imported:2, skipped:2, total:4}` (không phải 3/…); AutomationCard trên Dashboard vẫn hiển thị số của lần auto-import đầu.
- **Nguyên nhân:** `src/infrastructure/runtime/LocalServices.ts:194,326-352` chỉ set `proxyState` trong `runAutoProxyImport`; route `POST /api/proxies/import-local` tại `src/application/api/ControlServer.ts:554-584` gọi thẳng `importProxiesFromFile`, không cập nhật state automation. `ControlServer` chỉ nhận `automation: () => services.automation` (`src/controller.ts:21-25`).
- **Đề xuất:** thêm callback `recordProxyImport(result)` vào `ControlServer` options (nối từ `LocalServices`) để cập nhật `proxyState` sau mỗi lần import thủ công, hoặc đổi nhãn UI thành "Startup auto-import" để tránh hiểu nhầm.

### P2-3 — Log stdout local worker chứa URL target được đưa nguyên văn vào `/api/logs` và `dashboard.log`

- **Mức độ:** P2 (rủi ro riêng tư/redaction; `/api/logs` vẫn yêu cầu auth, chưa thấy lộ token/password).
- **Bằng chứng:**
  - Trong E2E, `/api/logs` trả về các dòng `[local-worker] info: Contextual click performed: "about" -> http://127.0.0.1:18082/about` và `Session completed successfully {"finalUrl":"http://127.0.0.1:18082/about",...}`.
  - Code ghi log URL: `src/application/traffic/TrafficOrchestrator.ts:190` (`...outcome` chứa `finalUrl`), `src/application/traffic/behaviors/GenericBehavior.ts:121` (`clickResult.href`).
  - `src/infrastructure/runtime/WorkerSupervisor.ts:136-147` pipe toàn bộ stdout/stderr worker vào `logger` của controller; `src/controller.ts:26-34` đẩy các log này vào ring buffer `/api/logs`.
  - Với target có query string (ví dụ `?token=...`), `finalUrl`/`href` có thể bị chép vào `/api/logs` (dù cần auth) và file `dashboard.log`, trái tinh thần "worker telemetry phải loại target query strings" trong `AGENTS.md`.
- **Đề xuất:** redact query string/userinfo khỏi URL trước khi log trong `TrafficOrchestrator`/`GenericBehavior` (dùng `publicUrl`-tương đương), hoặc lọc/redact URL trong `WorkerSupervisor.logOutput` trước khi đưa vào controller log.

---

## Quan sát & ghi chú khác

- **Owner Redis 6379:** ở lệnh kiểm tra đầu tiên của session, `127.0.0.1:6379` đang do PID `32280` (`redis-server.exe`) listen; đến lúc kiểm tra lại trong phần static checks thì không còn process `redis-server` nào và `6379` không listen. QA **không** chạy lệnh nào nhắm `6379` (không `redis-cli -p 6379`, không `Stop-Process` PID 32280, runtime luôn dùng `REDIS_URL=redis://127.0.0.1:6392`, các test đã chạy đều mock/không kết nối Redis). Ghi nhận để coordinator/owner đối chiếu.
- **Redis detached:** sau khi controller shutdown, Redis test `6392` vẫn sống đúng thiết kế; cần tự kill theo PID listen `6392` khi dọn (đã làm). Nên ghi rõ trong docs vận hành để tránh sót process.
- **`/api/system` ngay sau cold start:** HTTP sẵn sàng trước khi Redis/worker xong (~1s cho Redis, worker đăng ký trong vài giây); UI có nhánh "Redis is starting automatically" và Quick Start chờ `workerOnline` trước khi enable nút chạy — hợp lý.
- **`start-dashboard.cjs`:** chỉ build khi thiếu `dist/controller.js` / `web/dist/index.html`; nếu `dist/controller.js` có nhưng `dist/main.js` thiếu thì worker sẽ không spawn (chỉ log warn). Edge case thấp.
- **Không phát hiện rò rỉ token/password:** `dashboard.log` không chứa control token hoặc `pass1/pass2/pass3`; `/api/proxies` không chứa username/password; disk proxy JSON chỉ có `passwordEncrypted`.
- **Không phát hiện refs desktop/tauri còn sót** trong code runtime/UI/scripts.

## Mục chưa test được / giới hạn

- Chưa chạy full backend Jest suite và các suite opt-in cần Redis/browser/Android (`test:redis`, `test:browser`, `test:campaigns`, `test:lifecycle`, `test:android`).
- Chưa test Ctrl+C thật trên Windows console (chỉ test `POST /api/engine/shutdown`); chưa test macOS/Linux (chỉ chạy trên Windows).
- Chưa test từ network interface khác loopback (chỉ xác nhận `remoteAddress` check qua code + test `Host`/`Origin`; không bind ra ngoài loopback).
- Chưa click qua toàn bộ UI onboarding/Quick Start/import button trong Chrome headless (chỉ `--dump-dom` xác nhận render dashboard + automation card; các component đã có unit test 52/52 pass).
- Chưa test build/sign release (`release:verify`, binary worker, code signing) — ngoài phạm vi PR này.
