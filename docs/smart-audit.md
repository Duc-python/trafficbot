# Smart Automation Audit — Trafficbot Web Dashboard

- **Baseline:** `origin/feat/web-dashboard` @ `0f68f36` (PR #3)
- **Branch:** `docs/smart-audit` (read-only audit; no runtime code changed)
- **Scope:** controller, worker lifecycle, Redis, proxy pool/import, campaign/schedule automation, onboarding, web UX, loopback security.
- **Mục tiêu:** chỉ ra mọi điểm thủ công/ma sát/lỗi logic khiến app vẫn "dumb", kèm bằng chứng `file:line`, đề xuất cụ thể, rủi ro và contract tự động hóa.

---

## 1. TL;DR — 5 việc P0 phải làm trước

1. **Controller chưa orchestrate gì cả:** không tự bật Redis, không spawn worker, không kiểm tra browser, không mở dashboard. Clean machine vẫn phải mở terminal, build, chạy Redis, chạy controller, chạy worker bằng tay. (`src/controller.ts:7-39`, `src/main.ts:318-322`, `package.json:17-32`)
2. **Worker/enrollment là bẫy:** `BOT_ROLE` mặc định `both`; chạy binary worker trực tiếp hoặc sau khi enroll sẽ **tự enqueue session rác** tới `DEFAULT_URL` (`http://127.0.0.1:8080/`). Enrollment chỉ lưu mỗi `redisUrl`, wizard chỉ in lệnh `enroll` rồi đứng "Waiting for worker registration..." vĩnh viễn, không có bước 3 chạy worker. (`src/infrastructure/config/config.ts:40-41`, `src/main.ts:271-290`, `src/infrastructure/worker/EnrollmentService.ts:35-38`, `web/src/components/EnrollmentWizard.tsx:88-108`)
3. **Không có script 1 lệnh cho Windows:** `npm run worker` dùng cú pháp POSIX nên fail trên cmd/PowerShell; README lại hướng dẫn Windows dùng `npm run worker`. `npm run dashboard` chỉ build backend, không build `web/dist` → mở dashboard nhận 503. Không có script bật Redis/download browser. (`package.json:23-32`, `README.md:62-65`, `README.md:58-80`, `docs/web-dashboard.md:24-38`)
4. **Proxy chưa tự động, còn phân mảnh và mặc định sai:** không tự đọc `%USERPROFILE%\Desktop\proxy.txt`; `PROXY_LIST_FILE` chỉ được worker đọc và **không hiện** trong UI/API; campaign mới mặc định `proxyMode: 'direct'`; import UI cộng dồn trùng lặp mỗi lần; worker bỏ qua `PROXY_URL` cho job lấy từ queue. (`src/application/proxies/ProxyFilePool.ts:51-58`, `src/application/api/ControlServer.ts:433-470`, `web/src/pages/Campaigns.tsx:14-17`, `src/application/proxies/ProxyStore.ts:54-64`, `src/application/traffic/TrafficOrchestrator.ts:201-202`)
5. **Không có readiness gate cho worker:** manual session `POST /api/sessions` trả 202 dù 0 worker; `QueueService` fallback platform `'linux'` nên job nằm chết trong queue linux trên máy chỉ có Windows worker; campaign/runner có thể im lặng chờ không có lý do hiển thị. (`src/infrastructure/queue/QueueService.ts:78-97`, `src/application/api/ControlServer.ts:87-93`, `src/application/campaigns/CampaignRunner.ts:45-46`)

---

## 2. Hành trình người dùng thực tế từ máy sạch → campaign

| Bước | Hiện trạng | Ma sát / lỗi | Bằng chứng |
|---|---|---|---|
| 0. Chuẩn bị | Phải tự cài Node 22, `npm ci`, `npm ci --prefix web`, `npm run build`, `npm run build:web`, tải Chrome, cài/bật Redis | 6+ lệnh thủ công; không có preflight/auto-install; không có script Windows | `docs/web-dashboard.md:5-22`, `README.md:9`, `package.json:14-50` |
| 1. Bật Redis | Không có script; `npm run controller` chỉ retry `QueueService.initialize` mỗi 5s | Redis không bật → dashboard báo alert chung chung; không biết thiếu Redis hay sai URL/auth; Redis portable do worker bật sẽ chết theo worker | `src/controller.ts:32-36`, `src/infrastructure/queue/QueueService.ts:23-41`, `web/src/App.tsx:278-283` |
| 2. Bật controller | `npm run controller` cần `dist/` đã build; `npm run dashboard` không build web | Clean checkout mở `http://127.0.0.1:4782` thấy HTTP 503 "web dashboard is not built" | `package.json:22-23`, `src/application/api/ControlServer.ts:603-614` |
| 3. Thêm worker | Bấm "Add Worker" → Generate Setup → copy lệnh `trafficbot-worker-... enroll --token ... --server http://127.0.0.1:4782` → tự mở PowerShell chạy → vẫn phải tự chạy binary lần nữa | Wizard không có bước chạy worker; nút Generate không kiểm tra binary tồn tại; wizard không poll trạng thái, đứng "Waiting..." mãi; enroll chỉ ghi `config.json` chứa `redisUrl`; lệnh hardcode cổng 4782 | `web/src/components/EnrollmentWizard.tsx:26-32,88-108`, `src/infrastructure/worker/EnrollmentService.ts:35-38`, `src/infrastructure/worker/EnrollmentClient.ts:10-34` |
| 4. Worker online | Worker tự đăng ký bằng Redis key `traffic:workers:<hostname-pid>`, heartbeat 10s/TTL 30s; controller không hề spawn worker | Nếu Redis chưa sẵn sàng lúc worker khởi động, worker throw rồi thoát, không retry; chạy binary trực tiếp không set `BOT_ROLE=worker` → default `both` → tự tạo job rác; worker không có cơ chế tự khởi động lại | `src/infrastructure/worker/WorkerRegistry.ts:10-11,48-63`, `src/main.ts:162-172,224-267,318-322`, `src/infrastructure/config/config.ts:41` |
| 5. Proxy | Người dùng tự nhập/paste proxy hoặc set `PROXY_LIST_FILE` trong `.env` rồi restart cả controller lẫn worker | Không auto-detect Desktop `proxy.txt`; file pool không hiện trên dashboard; proxy store không dedupe; campaign mới mặc định direct; worker bỏ qua proxy env cho job queue | `web/src/pages/Proxies.tsx:63-85,260-340`, `src/application/proxies/ProxyStore.ts:54-64`, `web/src/pages/Campaigns.tsx:14-17`, `src/application/traffic/TrafficOrchestrator.ts:202` |
| 6. Tạo campaign | Mở modal ~15 trường → nhập URL/name/duration/concurrency/proxy mode → Save (tạo `draft`) → bấm Play → nếu chưa có worker nhận 409 | Luôn phải Save + Play; không có preset/quick-start; không tự chọn proxy/worker; lỗi validate bị thay bằng thông báo chung "Invalid campaign configuration"; không có trạng thái "đang chờ worker" trên campaign | `web/src/pages/Campaigns.tsx:14-17,69,75,156-160,281-308`, `src/application/api/ControlServer.ts:199-208,230-238`, `src/application/campaigns/CampaignStore.ts:94-107` |
| 7. Chạy & theo dõi | CampaignRunner tick 2s; ScheduleRunner tick 30s; UI WebSocket + poll 10s | Không có nút "Start local worker"/"Fix it"; Dashboard worker/session row bấm không có gì; Sessions không có form tạo manual session dù docs nói có | `web/src/pages/Dashboard.tsx:103-104,211,292`, `web/src/pages/Sessions.tsx`, `docs/web-dashboard.md:88` |

**Kết luận:** app hiện là bộ API/UI đầy đủ chức năng quản trị nhưng **thiếu hoàn toàn lớp "runtime supervisor"** và các luồng zero-touch. Người dùng vẫn là người vận hành Redis/worker/campaign bằng tay.

---

## 3. Findings P0 (chặn mục tiêu "không chạm bàn phím")

### P0-1 — Controller không quản lý vòng đời Redis/worker/browser

- **Bằng chứng:** `src/controller.ts:7-39` chỉ tạo `ControlServer`, đăng ký log callback, gọi `server.start()`, rồi retry `QueueService.initialize` 5s/lần. Không import/spawn `child_process`, không tìm binary, không quản lý PID. `src/main.ts:154-160` chỉ bật ControlServer khi tự set `CONTROL_API_ENABLED=true` (không dùng bởi controller). `src/main.ts:162-172` worker khởi động Redis một lần, lỗi là throw; `318-322` bắt lỗi rồi shutdown(1), không retry. `src/application/api/ControlServer.ts` không có route runtime/start-worker/start-redis nào.
- **Hệ quả:** Không có cách nào để "mở dashboard là worker xanh". Redis portable do worker/script ngoài bật sẽ chết khi tiến trình đó kết thúc; controller restart không kéo worker/Redis lên lại.
- **Đề xuất:** Thêm `EngineSupervisor` trong controller (chi tiết ở §5):
  - Quản lý Redis owned (spawn `redis-server.exe` loopback, health `PING`, restart backoff, chỉ kill process mình spawn).
  - Quản lý local worker owned (spawn `node dist/main.js --role worker` hoặc binary worker với env tường minh; `windowsHide:true`; restart backoff; log ring buffer).
  - Kiểm tra browser (Chrome/Edge) và tự `puppeteer browsers install chrome` hoặc hướng dẫn 1 click nếu thiếu.
  - Lifecycle: controller shutdown chỉ dừng worker/Redis do chính nó spawn; không đụng tiến trình externally managed (đúng quy tắc AGENTS.md).
- **Rủi ro nếu không làm:** Người dùng tiếp tục phải mở PowerShell thủ công; worker/Redis chết im lặng; không thể giao sản phẩm cho người không rành kỹ thuật.

### P0-2 — Worker role/enrollment trap: phantom sessions + wizard không bao giờ hoàn tất

- **Bằng chứng:**
  - `ConfigSchema` mặc định `BOT_ROLE: 'both'` (`src/infrastructure/config/config.ts:41`), `REDIS_URL` mặc định `redis://127.0.0.1:6379` (`:40`).
  - `src/main.ts:271-290`: nếu `Config.BOT_ROLE !== 'worker'` và distributed, worker tự enqueue `MAX_SESSIONS` job `makeJob(Config,index)` vào `DEFAULT_URL`. Vì vậy chạy `trafficbot-worker-windows.exe` trực tiếp (README khuyến nghị `README.md:78-79`) hoặc chạy sau `enroll` mà không có env `BOT_ROLE=worker` sẽ **tạo traffic rác** tới `http://127.0.0.1:8080/`.
  - `EnrollmentService.getWorkerConfig()` chỉ trả `{ redisUrl }` (`src/infrastructure/worker/EnrollmentService.ts:35-38`); không trả `role`, `platform`, `controlUrl`, `sessionsDataDir`, `proxyListFile`.
  - `EnrollmentClient.loadConfig()` chỉ đọc và set `REDIS_URL` (`src/main.ts:103-108`), không set role.
  - `EnrollmentWizard` sau khi tạo token chỉ hiển thị bước 1 chuẩn bị binary, bước 2 chạy lệnh `enroll`, rồi spinner "Waiting for worker registration..." không có polling hay điều kiện dừng (`web/src/components/EnrollmentWizard.tsx:88-108`). Không có bước 3 "chạy worker"; không có nút "Start local worker".
- **Hệ quả:** Người dùng làm đúng theo wizard vẫn phải tự mở PowerShell chạy binary; nếu chạy theo README sẽ tạo session rác; onboarding không bao giờ báo worker online từ wizard.
- **Đề xuất:**
  - Worker chỉ được phép chạy như worker khi role tường minh: thêm CLI `--role worker`; enrollment config lưu `role: 'worker'`; worker main đọc config trước khi parse Config hoặc override role; supervisor truyền `BOT_ROLE=worker`.
  - Tuyệt đối không cho worker standalone tự enqueue producer batch; chỉ `BOT_ROLE=producer|both` do người dùng/supervisor chủ động.
  - Enrollment local: nút "Add Worker" gọi API controller để supervisor spawn worker ngay; hoặc wizard hiển thị nút "Start local worker" sau khi generate token. Enrollment remote: trả thêm `role`, `platform`, `controlUrl`, `workerDefaults`, hướng dẫn 1 lệnh duy nhất (`... enroll ... && ... run` hoặc `--start`).
  - Worker startup nên retry Redis với exponential backoff thay vì exit ngay (`src/main.ts:162-172,318-322`) để supervisor có thời gian bật Redis.

### P0-3 — Windows bootstrap và "1 lệnh" bị hỏng/thiếu

- **Bằng chứng:**
  - `package.json:25-28`: `"worker": "BOT_ROLE=worker node dist/main.js"`, `"worker:macos": ...`, `"worker:android": ...` là cú pháp POSIX. Trên Windows npm chạy script bằng `cmd.exe` → `'BOT_ROLE' is not recognized...`; `npm run worker` fail. README lại ghi Windows dùng `npm run worker` (`README.md:62-65`), mâu thuẫn với `docs/web-dashboard.md:74-77`.
  - `package.json:23`: `"dashboard": "npm run build && node dist/controller.js"` không build `web/`; clean checkout mở dashboard nhận 503 (`src/application/api/ControlServer.ts:603-614`). `"controller": "node dist/controller.js"` yêu cầu đã build trước.
  - Không có script nào khởi động Redis; `scripts/wait-for-redis.cjs` tồn tại nhưng không được dùng trong `package.json`. Không có script kiểm tra/tải browser (`download-browsers` phải gọi tay).
  - Không có script start all (controller + Redis + worker + mở browser). `scripts/setup-linux.sh` chỉ cho Linux (`package.json:36`).
- **Đề xuất:** Thêm Node script cross-platform `scripts/start-local.cjs` (không phụ thuộc cú pháp shell/PowerShell, `spawn` với `shell:false`, `windowsHide:true`):
  - `npm run start:local` / `npm run up`: kiểm tra Node >= 22, cài dependency nếu thiếu, build backend+web nếu thiếu/cũ, kiểm tra browser, khởi động controller; controller supervisor tự lo Redis + worker; mở `http://127.0.0.1:4782` bằng `start`/`open`/`xdg-open`.
  - Sửa npm scripts: dùng `node scripts/run-role.cjs worker` hoặc CLI flag `node dist/main.js --role worker` thay cho env POSIX; `dashboard` chạy thêm `build:web`; thêm `prestart`/`predev:engine` build thiếu.
  - Cập nhật README + docs/web-dashboard.md thống nhất một luồng Windows.

### P0-4 — Proxy automation phân mảnh, vô hình và mặc định "direct"

- **Bằng chứng:**
  - **Không auto-import Desktop:** không có tham chiếu nào tới `Desktop`/`proxy.txt` trong `src/`; `ProxyFilePool.filePath` chỉ đọc `Config.PROXY_LIST_FILE` (`src/application/proxies/ProxyFilePool.ts:51-58`, `src/infrastructure/config/config.ts:26`). Người dùng phải tự set env + restart; không có watcher/reload (`ProxyFilePool.reset()` không được gọi ở đâu; `loadState` lazy `ProxyFilePool.ts:207-258`).
  - **File pool vô hình:** `GET /api/proxies` chỉ đọc `proxyStore.list()` (`src/application/api/ControlServer.ts:433-470`); `proxyFilePool` không được trả về. `ProxyAllocator.acquire` ưu tiên file pool nếu có, còn UI vẫn hiển thị 0 proxy/"Existing automatic selection" không rõ nguồn (`src/application/proxies/ProxyAllocator.ts:49-57`). `resolveConfiguredProxies()` trong `ControlServer.ts:767-786` là dead code, không được gọi.
  - **Campaign mới mặc định direct:** `EMPTY.proxyMode = 'direct'` (`web/src/pages/Campaigns.tsx:14-17`); option "Existing automatic selection" chỉ có nếu người dùng tự đổi. Proxy mode `auto` không hiển thị nguồn proxy nào sẽ dùng.
  - **Import thủ công + trùng lặp:** `BulkImportModal` bắt người dùng paste text (`web/src/pages/Proxies.tsx:260-340`); parser client (`web/src/services/proxyParser.ts:24-88`) yếu hơn parser server (`src/application/proxies/ProxyList.ts:38-112`) — không hỗ trợ IPv6, percent-encoding, `scheme://host:port:user:pass`, password chứa `:`. Server `POST /api/proxies/bulk` gọi `proxyStore.add` cho từng item; `ProxyStore.add` sinh UUID ngẫu nhiên mỗi lần (`src/application/proxies/ProxyStore.ts:54-64`) → import lại cùng file tạo bản trùng; nếu item giữa lỗi thì các item trước đã ghi (partial import) nhưng trả 500 (`ControlServer.ts:538-565`).
  - **Worker bỏ qua proxy env cho job queue:** `ProxyAllocator.acquire` chỉ dùng `data.proxyPool` → `proxyFilePool` → `proxyStore` (`ProxyAllocator.ts:26-58`); `PROXY_URL/PROXY_PORT/PROXY_USER/PROXY_PASS` chỉ được nhét vào `makeJob` cho local/producer batch (`src/infrastructure/config/session.ts:11`), không áp dụng cho campaign/manual session từ dashboard (`TrafficOrchestrator.ts:202-216`). Settings `proxyConfigured` lại chỉ phản ánh env này (`ControlServer.ts:811`) → UI báo đã cấu hình proxy nhưng job thực tế có thể đi direct/không proxy.
  - **Healthcheck hạn chế:** TCP only, không test auth (`ProxyHealthChecker.ts:24-51`, README:147); file pool chỉ sweep 1 lần lúc load, proxy `unavailable` không tự phục hồi đến khi restart worker (`README.md:147`); store `/api/proxies/:id/test` chỉ TCP tới endpoint và không cập nhật status healthy (`ControlServer.ts:518-536`).
- **Đề xuất:**
  - Controller auto-import: mặc định dò `%USERPROFILE%\Desktop\proxy.txt` (và `PROXY_LIST_FILE`, `PROXY_IMPORT_PATHS` allowlist); parse bằng parser server (hỗ trợ `host:port:user:pass`, BOM, comment); dedupe bằng hash ổn định `protocol|host|port|username` (hoặc đủ credential hash, không log credential); upsert vào `proxyStore` với stable ID/source=`desktop-file`; watcher `fs.watch` debounce + reload; trả metadata `{source, file, importedAt, valid, invalid, duplicates, healthy, total}` qua `/api/proxies` (không lộ password). Không cho client browser đọc path tuỳ ý — chỉ allowlist path mặc định/env.
  - Hợp nhất nguồn proxy: `ProxyAllocator` + `GET /api/proxies` dùng chung catalog (store + file + env); hoặc controller materialize toàn bộ proxy đã chọn vào job (`proxyPool`) để worker không phụ thuộc path local; nếu worker remote, proxy pool phải đến từ job/Redis chứ không phải file trên máy controller.
  - Campaign mặc định `auto`; nếu có proxy nguồn tự động, hiển thị rõ "Auto: Desktop proxy.txt (N healthy)"; nếu không có proxy nào thì cảnh báo trước khi chạy direct (hoặc yêu cầu xác nhận).
  - Bulk import idempotent (dedupe server-side theo `protocol|host|port|username`), validate toàn bộ trước khi ghi (all-or-nothing), trả `{added, skippedDuplicates, invalid}`; dùng chung schema/parser server; thêm file picker/nút "Import from Desktop proxy.txt" và nút "Recheck all".
  - Sửa `TrafficOrchestrator.runFromJob`: khi `proxyMode` là auto/undefined và không có file/store, fallback `PROXY_URL/PORT/USER/PASS` của worker (nếu có) — hoặc bỏ hẳn env proxy khỏi Settings để tránh ảo giác.
- **Rủi ro nếu không làm:** owner vẫn phải paste proxy thủ công; campaign mới có thể chạy direct ngoài ý muốn (rủi ro lộ IP thật); import lặp gây phình file store và lease map; remote worker không có proxy đúng.

### P0-5 — Không có readiness gate; fallback queue `linux` làm job treo vĩnh viễn

- **Bằng chứng:**
  - `POST /api/sessions` chỉ kiểm tra schema + Redis ready rồi `source.submit` (`ControlServer.ts:87-93`); không kiểm tra có worker compatible hay không. `QueueService.addSession`: nếu không tìm thấy worker compatible thì `platform = 'linux'` (`QueueService.ts:78-97`). Trên máy chỉ có Windows worker (platform windows), job manual/không requirement sẽ vào queue linux và không bao giờ được nhặt; UI hiển thị "queued" mãi.
  - Campaign create/activate có check worker (`ControlServer.ts:230-238`) nhưng `CampaignRunner` khi không có worker chỉ `continue` im lặng (`CampaignRunner.ts:45-46`), không ghi blocker vào campaign; UI không biết vì sao campaign active không chạy.
  - `POST /api/sessions` lỗi trả 409 "Session could not be scheduled; check worker compatibility" cho mọi nguyên nhân (Redis timeout, proxy pool lỗi, queue lỗi) (`ControlServer.ts:91-92`).
- **Đề xuất:**
  - Bỏ fallback `'linux'`: nếu không có worker compatible → throw lỗi rõ ràng `NO_COMPATIBLE_WORKER` (hoặc lưu vào queue `unknown` + UI cảnh báo), không nhét bừa vào platform.
  - Trước khi nhận session/campaign: kiểm tra `WorkerRegistry.getAvailableWorkers()` lọc theo requirements (platform, browser, device, capacity) + heartbeat tươi; trả 409 kèm danh sách worker hiện có/thiếu gì.
  - Campaign có `blockedReason` (`no_worker`, `proxy_pool_unavailable`, `circuit_open`, `paused`), broadcast qua snapshot để UI hiển thị badge + nút hành động ("Start local worker").
  - Controller supervisor tự bật worker trước khi cho campaign active (hoặc nút Activate tự gọi ensure runtime).

---

## 4. Findings P1

### P1-1 — Onboarding & trạng thái "Worker connected" không đáng tin cậy

- **Bằng chứng:**
  - `Onboarding.tsx:24` coi `status === 'healthy' || 'degraded'` là server ready; trạng thái mặc định của controller khi Redis chết là `degraded` (`ControlState.ts:14-21`) → step "Control Server running" vẫn tick dù Redis down.
  - `Onboarding.tsx:26` dùng `data.system.counts.workers`; counter này = `workers.length` (`ControlState.ts:65`), gồm cả worker `disabled`/`draining` (`WorkerView.status`) và worker vừa chết vẫn còn trong Redis tới 30s do TTL (`WorkerRegistry.ts:10-11,48-63`). Dashboard "Workers online" cũng dùng cùng counter nên không thể lệch trong cùng snapshot, nhưng trạng thái có thể **stale/flicker** khi snapshot timeout trả state mặc định (`ControlState.ts:16-21`, xem P1-2).
  - `Onboarding.tsx:18-22` chỉ fetch campaigns một lần khi `[connection, dismissed]`; tạo campaign mới khi onboarding đang mở không cập nhật `hasCampaigns`.
  - `Onboarding.tsx:13-15,39-47`: skip/hoàn thành lưu `localStorage` vĩnh viễn; reset cấu hình/máy mới không hiện lại; auto-dismiss sau 3s kể cả khi user chưa thấy.
  - Không có nút hành động trong onboarding ("Start local worker", "Import proxies", "Create quick campaign"); chỉ là text tĩnh.
  - "Worker connected" hiển thị không kèm số lượng; nếu muốn khớp owner complaint, nên hiển thị `N workers online` và chỉ tick khi có ít nhất 1 worker heartbeat tươi < 20s, không disabled/draining, compatible.
- **Đề xuất:** logic onboarding thuần derived từ runtime snapshot + `/api/system.runtime`: `controllerRunning`, `redisReady`, `workerReady = workers.some(status not disabled/draining && heartbeatAge < 20s)`, `campaignReady` (refetch khi tạo campaign hoặc dùng event/Context), `proxyReady` (tùy chọn). Không auto-dismiss vĩnh viễn; lưu dismiss theo `controllerId`/version, có nút "Show setup". Mỗi bước thiếu có nút fix tương ứng gọi runtime API. Không dùng `degraded` cho server ready khi Redis unavailable.

### P1-2 — Redis alert cũ / chẩn đoán bị nuốt / snapshot timeout giả "Redis unavailable"

- **Bằng chứng:**
  - `RuntimeControlSource.snapshot()`: nếu `collect()` vượt `deadline(2500ms)` thì catch trả `state` gốc với `system.redis = 'unavailable'` và counts 0 (`ControlState.ts:14-21`). `collect()` chạy tuần tự `getJobCounts`, `getJobs([...],0,199)` rồi `await job.getState()` cho từng job trên từng queue (`ControlState.ts:27-39`) — N+1 request Redis; với nhiều job/queue hoặc Redis chậm có thể vượt 2.5s → UI hiện alert "Redis is unavailable" **dù Redis đang ready**, lặp lại mỗi 2s; alert có thể kẹt/lúc ẩn lúc hiện.
  - `controller.ts:32-36` bỏ qua toàn bộ error khi `QueueService.initialize` fail, chỉ retry im lặng; `QueueService.initialize` gom mọi lỗi thành `'Required Redis infrastructure did not become ready'` (`QueueService.ts:38-40`); UI chỉ hiện cảnh báo chung "Redis is unavailable ... cannot be saved or read" (`App.tsx:278-283`), không có URL/port/error code, không nút "Start Redis"/"Retry now".
  - `ControlState.collect` hardcode `system.status='healthy'` khi collect xong dù 0 worker, không browser, không worker compatible (`ControlState.ts:63`).
  - `GET /api/settings` trả `redisUrl` từ `process.env.REDIS_URL` sanitize chuỗi `***` (`ControlServer.ts:804`), không phải `Config.REDIS_URL`/URL runtime thực tế nếu config lấy từ file khác; dễ gây hiểu nhầm khi chẩn đoán.
  - `Settings` lưu `.env` ở `~/.trafficbot/.env` rồi yêu cầu restart controller + worker; không có dirty-state lưu bền: banner `restartRequired` chỉ có trong response PATCH, reload trang mất banner dù vẫn chưa restart (`Settings.tsx:103`, `ControlServer.ts:572-579`).
  - Thứ tự dotenv: `~/.trafficbot/.env` load trước repo `.env` (`config.ts:7-8`), nên saved settings **đè** repo `.env`, trái với ghi chú UI "Explicit environment variables take precedence over saved settings" (`Settings.tsx:184-186`).
- **Đề xuất:** tách `redisReady` (ping/status) khỏi `snapshot` timeout; khi timeout giữ snapshot cũ + cờ `snapshotStale/error`, không đổi `redis` thành `unavailable`; dùng `pipeline` hoặc `getJobs` không gọi `job.getState()` từng job (BullMQ trả state theo nhóm hoặc lưu state trong job data/Redis hash); thêm runtime endpoint trả `{redis: {status, urlHost, managed, pid, lastError, retryAt}}`; alert có nút "Retry/Start managed Redis" + log lỗi đã sanitize; lưu `restartPending`/config version để banner bền; sửa ghi chú precedence hoặc đổi thứ tự load (shell env > repo .env > saved settings nếu muốn đúng ghi chú).

### P1-3 — Campaign & schedule vẫn nhiều bước, hai hệ lịch chạy song song và có lỗi logic

- **Bằng chứng:**
  - Campaign mới tạo luôn `status: 'draft'` (`CampaignStore.ts:94-107`); muốn chạy phải Save rồi Play; `CampaignRunner` chỉ dispatch `status === 'active'` (`CampaignRunner.ts:28`).
  - `CampaignForm` mặc định `proxyMode: 'direct'` (`Campaigns.tsx:14-17`); `schedule` nằm trong campaign form (`Campaigns.tsx:129-149`) trong khi vẫn có trang `Schedules` và `ScheduleRunner` riêng. Hai hệ này:
    - `CampaignRunner` xử lý `campaign.schedule` (`CampaignRunner.ts:42-59`).
    - `ScheduleRunner` fire các `ScheduleView` độc lập, chỉ bỏ qua campaign `paused` (`ScheduleRunner.ts:129-132`), **không bỏ qua `draft`/`completed`**, và submit trực tiếp `campaignJob(campaign, s.runCount)` (`ScheduleRunner.ts:135-138`) **không qua** kiểm tra `totalSessions`, `outstanding`, worker compatibility của CampaignRunner → có thể chạy campaign draft/completed, vượt max/concurrency (worker chỉ chặn nếu `traffic:campaign-limit` đã được set bởi PATCH active; campaign draft chưa từng active thì không có limit Redis → fallback `campaignConcurrency`).
    - `ScheduleRunner` `once` chỉ fire trong cửa sổ 60s (`ScheduleRunner.ts:10,101-106`); controller tắt quá 60s sẽ không bao giờ fire nhưng schedule vẫn enabled với `nextRunAt` quá khứ.
  - Validation lỗi bị thay bằng thông báo chung: `POST/PUT /api/campaigns` catch mọi lỗi trả `400 {error: 'Invalid campaign configuration'}` (`ControlServer.ts:199-221`); schedule tương tự; không trả field-level zod issues.
  - `CampaignRunner` khi thiếu worker `continue` im lặng (`CampaignRunner.ts:45`); UI không có blocker reason.
- **Đề xuất:**
  - Một scheduler duy nhất: bỏ `schedule` khỏi campaign hoặc coi campaign schedule chỉ tạo/sync Schedule record; `ScheduleRunner` phải gọi chung `dispatchCampaign()` có gate `status === 'active'`, worker check, maxSessions, concurrency; hoặc gộp hẳn vào CampaignRunner.
  - Quick-start: thêm `POST /api/campaigns/quick` hoặc nút "Save & Start" trong form (tạo active + dispatch ngay), mặc định `proxyMode: 'auto'`, presets duration/intensity, auto chọn worker platform khả dụng; thêm nút "Run now" trên row cho draft; `CampaignView.blockedReason`.
  - Trả zod issues (`path`, `message`) trong lỗi 400; nút Play disabled kèm tooltip nếu không có worker compatible; hiển thị lý do 409 rõ ràng.
  - `once` quá hạn: đánh dấu `missed`/disable + hiển thị trong UI thay vì treo enabled mãi.

### P1-4 — Bảo mật loopback: origin dev Vite mặc định + WS cookie + credential trong job

- **Bằng chứng:**
  - `allowedControlOrigins()` luôn thêm `http://localhost:5173` và `http://127.0.0.1:5173` kể cả production (`src/application/api/ControlAuth.ts:38-55`); WebSocket chỉ kiểm `validOrigin(origin)` + cookie/token (`ControlServer.ts:624-632`). Cookie `tb_control` không có `Secure` (loopback HTTP nên chấp nhận được) và không có `Max-Age` (`ControlAuth.ts:20-24`, set tại `ControlServer.ts:598,607`). Vì cookie theo host (port-agnostic) và `SameSite=Strict` coi `127.0.0.1:5173` và `127.0.0.1:4782` là same-site, một trang local bất kỳ chạy ở cổng 5173 (hoặc Vite dev server) có thể mở WebSocket `/events` với cookie và đọc snapshot; các POST không cần body (`/api/campaigns/pause-all`, `/api/engine/shutdown`) là simple request gửi được kèm cookie dù response bị CORS chặn (`ControlServer.ts:54` không set `Access-Control-Allow-Credentials`). Đây là rủi ro local DoS/đọc dữ liệu phiên.
  - `validOrigin('')` trả `true` khi không có Origin (`ControlAuth.ts:59-62`); mutating request từ client cũ/form/curl không Origin vẫn qua nếu có cookie; nên yêu cầu `Origin` hoặc custom header cho mutating browser routes.
  - Cookie auto-set trên mọi request GET rơi vào SPA fallback, kể cả favicon/asset path không khớp (`ControlServer.ts:596-608`).
  - `ControlServer.ts:59-61` cho phép `POST /api/workers/register` không auth (đúng thiết kế single-use token), nhưng `consumeToken` xoá token trước khi worker ghi config xong; nếu worker lỗi ghi file phải xin token mới.
  - **Credential proxy nằm trong job BullMQ:** `QueueService.addSession` giải mã password proxy store rồi nhúng thẳng vào `jobData.proxyPool[].proxy.password` (`QueueService.ts:65-73`), job nằm trong Redis key; bất kỳ ai đọc Redis local (hoặc AOF/RDB, worker khác) đều thấy mật khẩu proxy. Không log ra nhưng at-rest plaintext trong Redis. Redis mặc định không password (`redis://127.0.0.1:6379`) và supervisor sắp thêm càng cần cân nhắc.
- **Đề xuất:** chỉ thêm Vite origins khi `NODE_ENV === 'development'` hoặc qua `CONTROL_WEB_ORIGINS`; bỏ cookie auth trên WS nếu Origin là dev origin (hoặc yêu cầu token subprotocol); yêu cầu `Origin`/`X-Requested-With` cho mọi non-GET `/api/*` (CSRF defense-in-depth); xem xét `__Host-` prefix không dùng được vì path/loopback scheme; thêm `Max-Age` ngắn cho cookie hoặc rotate token; không nhúng plaintext proxy password vào job — dùng proxy reference + controller/Redis ACL, hoặc mã hoá envelope bằng key worker/controller chia sẻ; bật Redis `requirepass`/ACL khi managed mode và bind loopback.

### P1-5 — UI còn nút chết / thiếu luồng / trạng thái không cập nhật

- **Bằng chứng:**
  - Dashboard: `WorkerBar` và `SessionRow` là `<button>` có `onClick` set `_selectedWorker`/`_selectedSession` nhưng state không được render/điều hướng đi đâu (`web/src/pages/Dashboard.tsx:22-36,68-92,103-104,211,292`) → click vô tác dụng.
  - Sessions: không có form tạo manual session dù `docs/web-dashboard.md:88` nói "plus manual session submission"; `sessionApi` chỉ có diagnostics/stop/retry (`web/src/services/api.ts:38-42`), route `POST /api/sessions` không có UI.
  - Profiles: chỉ load 1 lần khi mount, không poll/refetch (`Profiles.tsx:105-111`), xóa xong không cập nhật các nơi khác.
  - Settings: khi toggle boolean đang edit, label hiển thị `{raw ? 'enabled' : 'disabled'}` lấy từ settings cũ thay vì giá trị form boolean (`Settings.tsx:152-160`); `redisUrl` cho edit nhưng thực tế phải restart cả controller/worker, không có nút restart.
  - `EnrollmentWizard`: không kiểm tra binary tồn tại, không có bước 3, không auto-close khi worker online (`EnrollmentWizard.tsx:88-108`); nút copy lệnh hardcode `127.0.0.1:4782` bất kể `window.location.origin`/CONTROL_PORT (`:29-30`).
  - `Proxies`: nút "Test" gọi TCP endpoint và toast nói "egress authentication is checked during sessions" nhưng không cập nhật status/không test auth (`Proxies.tsx:112`, `ControlServer.ts:518-536`); sau khi test latency lưu vào store nhưng load lại list không thấy status thay đổi.
  - `Logs`: nút Clear chỉ xoá state local, poll 3s sau load lại đầy (`Logs.tsx:62-88,132`); Export không revoke URL sau khi click xong (`:95-101` minor).
  - `FleetUpdateModal`/`Workers` drain/disable gọi API nhưng không hiển thị toast/thành công; lỗi bị bỏ qua (promise không catch) (`Workers.tsx:55-60`).
- **Đề xuất:** thêm panel detail/navigation cho Dashboard row hoặc bỏ button; thêm "Quick session" form ở Sessions (URL, duration, proxy auto) dùng defaults; Profiles poll 5-10s hoặc dùng snapshot event; Settings toggle label theo form state, thêm nút "Restart controller" (gọi endpoint shutdown/relaunch supervisor) và hiển thị dirty config; EnrollmentWizard poll `/api/snapshot` workers, hiện trạng thái từng bước và nút "Start local worker"; Proxy test trả kết quả auth/health rõ ràng và cập nhật status; thêm toast/lỗi cho worker actions.

### P1-6 — Đồng bộ liên tiến trình (controller ↔ worker) qua filesystem tương đối

- **Bằng chứng:** `ControlServer.listProfiles()` đọc `process.env.SESSIONS_DATA_DIR || './sessions'` theo CWD của controller (`ControlServer.ts:732-765`); worker ghi/đọc `Config.SESSIONS_DATA_DIR` mặc định `'./sessions'` theo CWD của worker (`config.ts:18`, `TrafficOrchestrator.ts:199`). Nếu controller và worker chạy từ thư mục khác nhau (hoặc service/desktop khác CWD), controller không thấy profile worker tạo, và persistent profile lock `acquireProfile` có thể không đồng bộ giữa nhiều worker; `CampaignStore`/`ProxyStore` cũng dùng `./sessions` tương đối (`CampaignStore.ts:33`, `ProxyStore.ts:11`). `PROXY_LIST_FILE` chỉ được resolve trên worker (`README.md:130`), còn UI controller lại hiển thị proxy store của controller → hai thế giới dữ liệu khác nhau.
- **Đề xuất:** supervisor/controller resolve `SESSIONS_DATA_DIR` thành absolute path (mặc định cạnh `~/.trafficbot/data` hoặc `<repo>/sessions`), truyền cùng env cho worker; mọi store dùng cùng helper `resolveDataDir()`; profile lock qua Redis/file lock chung; proxy catalog chia sẻ qua controller/Redis thay vì mỗi worker tự đọc file riêng. Nếu remote worker: job phải mang đủ proxy/profile policy, không phụ thuộc file controller.

---

## 5. Trả lời trực tiếp: Controller cần làm gì để worker tự lên xanh mà người dùng không chạm bàn phím?

### 5.1 Cơ chế đề xuất: `EngineSupervisor` (controller-owned runtime)

Controller trở thành **single entrypoint** sở hữu vòng đời runtime local; dashboard chỉ là UI của controller.

1. **Bootstrap controller (`src/controller.ts`):**
   - Khởi tạo `EngineSupervisor` trước/during `ControlServer.start()`.
   - Supervisor có state machine công khai: `redis: stopped|starting|ready|degraded|external`, `worker: stopped|starting|online|restarting|failed`, `browser: ok|missing|installing`.
   - Không chặn HTTP server chờ worker; dashboard vẫn mở được và hiển thị tiến độ từng bước.

2. **Managed Redis (chỉ khi cần):**
   - Mode `REDIS_MODE=auto|managed|external` (mặc định `auto`).
   - `auto`: nếu `REDIS_URL` trỏ loopback (mặc định `redis://127.0.0.1:6379`) và TCP/PING fail → tìm binary theo thứ tự: `REDIS_SERVER_BIN`, `resources/redis/redis-server.exe` (bundled), `.local/redis/redis-server.exe`, `PATH`.
   - Spawn `redis-server.exe --bind 127.0.0.1 --port <port> --protected-mode yes --save "" --appendonly no --dir <abs runtime dir> --logfile <abs log>` với `windowsHide:true`, `detached:false`, stdio pipe vào log ring buffer controller (sanitize).
   - Health loop `PING` mỗi 1s, exponential backoff restart (1s,2s,5s, max 30s), max attempts + lỗi rõ ràng.
   - Ghi `runtime/redis.pid` + `owner=controllerInstanceId`; startup dọn pid file cũ **chỉ khi** verify process còn sống và đúng command line/owner (tránh kill Redis ngoài).
   - Shutdown controller: gửi `SHUTDOWN NOSAVE`/`SIGTERM` cho đúng PID con; trên Windows dùng `taskkill /PID <pid> /T` (không `/F` trước, fallback `/F` sau timeout); **không đụng Redis external**.
   - Worker không bao giờ spawn/own Redis.

3. **Managed local worker:**
   - Mode `AUTO_START_WORKER=true` (mặc định true cho local/packaged; có thể tắt bằng env cho deployment chỉ controller).
   - Chỉ start sau khi Redis `ready`. Chọn entry: nếu có `dist/trafficbot-worker-windows.exe`/binary packaged → dùng binary; ngược lại dùng `process.execPath dist/main.js --role worker` (hoặc `scripts/run-role.cjs worker`) với `cwd` repo/package root.
   - Env truyền tường minh (không phụ thuộc POSIX shell):
     ```text
     BOT_ROLE=worker
     WORKER_PLATFORM=auto            # hoặc windows/macos/linux
     REDIS_URL=<resolved controller redis url>
     SESSIONS_DATA_DIR=<abs data dir>
     MAX_SESSIONS=<controller setting>
     HEALTH_PORT=<free port do controller cấp>
     CONTROL_API_ENABLED=false
     TRAFFICBOT_MANAGED_BY=controller
     TRAFFICBOT_CONTROLLER_ID=<instance uuid>
     PROXY_LIST_FILE=<abs path nếu có/được phép>
     HEADLESS / HUMAN_BEHAVIOR / ... kế thừa từ config
     ```
   - `windowsHide:true`, `stdio: ['ignore','pipe','pipe']`, log pipe vào controller log service `worker[local]` (giới hạn dòng, không ghi credential). Không truyền `CONTROL_TOKEN` trừ khi worker thực sự cần gọi API controller.
   - Đăng ký/heartbeat: dùng đúng contract Redis hiện có `traffic:workers:<workerId>` TTL 30s, heartbeat 10s (`WorkerRegistry.ts`). Bổ sung optional fields vào schema/heartbeat: `managedBy: 'controller'|'external'`, `controllerId`, `pid`, `startedAt`, `browserProbeAt` để UI/supervisor biết worker nào do mình quản lý.
   - Supervisor coi worker `online` khi snapshot có worker `managedBy=controller` + `controllerId` + heartbeat tươi < 20s (hoặc key Redis còn TTL); nếu process thoát/crash → restart với backoff (1s,2s,5s,... max 30s; giới hạn restart window; sau N lần fail → state `failed` + `lastError` + nút "Retry").
   - Trước khi start worker, supervisor có thể kiểm tra browser: nếu thiếu Chrome/Edge và cần tải → chạy `puppeteer browsers install chrome` một lần (hoặc mark `browser: missing` + nút install); worker tự detect browser đã cài.
   - `desiredWorkerCount`=1 (hoặc `LOCAL_WORKERS`); nếu đã có external worker khỏe thì `AUTO_START_WORKER=auto` không cần spawn trùng (tránh 2 worker cùng tranh queue ngoài ý muốn), nhưng vẫn nên spawn nếu chưa có worker compatible.

4. **Worker startup resilience:**
   - Sửa `main.ts` worker để retry `QueueService.initialize` với backoff thay vì `bootstrap().catch(shutdown(1))`; log rõ `Redis chưa sẵn sàng, thử lại sau Xs`.
   - Worker chỉ chạy đúng vai trò: CLI `--role worker` ghi đè `BOT_ROLE`, enrollment config `role` được áp dụng trước khi đọc Config; default `both` chỉ áp dụng khi chạy `npm start` legacy, không áp dụng cho binary `trafficbot-worker-*` (kiểm tra `process.argv[0]`/executable name hoặc bắt buộc `--role`).
   - Worker không tự enqueue producer batch khi role worker.

5. **API contract mới (authenticated loopback như mọi `/api/*`):**
   - `GET /api/system` bổ sung block (hoặc route riêng `GET /api/runtime`):
     ```json
     {
       "controller": { "id": "uuid", "uptimeSeconds": 123 },
       "redis": { "state": "ready|starting|failed|external", "managed": true, "host": "127.0.0.1", "port": 6379, "pid": 1234, "attempts": 0, "lastError": "sanitized" },
       "worker": { "state": "online|starting|restarting|failed", "managed": true, "pid": 5678, "desired": 1, "online": 1, "workerIds": ["..."], "attempts": 0, "lastExit": null, "lastError": "sanitized" },
       "browser": { "state": "ok|missing|installing", "executable": "chrome|edge" }
     }
     ```
   - `POST /api/runtime/ensure` body `{ startWorker?: boolean, startRedis?: boolean }` → idempotent, trả runtime state; dùng cho onboarding nút "Fix / Start local worker".
   - `POST /api/runtime/worker/restart` → restart worker do controller quản lý (drain nếu có session active hoặc force theo body).
   - `POST /api/runtime/redis/restart` → chỉ cho managed Redis.
   - `GET /api/runtime/logs?limit=200` → log ring buffer của supervised children (sanitize secret/URL query).
   - `POST /api/workers/enrollment` response choose keep token; `POST /api/workers/register` response:
     ```json
     { "setupConfig": { "role": "worker", "redisUrl": "...", "controllerUrl": "http://127.0.0.1:4782", "workerDefaults": { "platform": "auto", "maxSessions": 1, "sessionsDataDir": "C:\\\\...\\\\sessions", "proxyListFile": "..." } } }
     ```
     (không trả control token trong setupConfig; remote worker chỉ cần Redis URL + role).
   - WebSocket events thêm `runtime.updated` (cùng payload runtime) để onboarding/Workers cập nhật tức thì; hoặc snapshot `ControlSnapshot.system.runtime`.

6. **Proxy auto-import contract (cùng supervisor/controller):**
   - Env: `PROXY_AUTO_IMPORT=true` (mặc định true nếu file tồn tại), `PROXY_IMPORT_PATHS` (mặc định `%USERPROFILE%\Desktop\proxy.txt` trên win32, `~/Desktop/proxy.txt` trên unix; `PROXY_LIST_FILE` nếu set).
   - Khi start + watcher thay đổi: parse server-side, dedupe stable hash, upsert store (`source: 'desktop-file'`, `sourcePathHash` hoặc basename), sweep health nền, broadcast `proxies.updated`.
   - `POST /api/proxies/import` body `{ mode: 'auto'|'text'|'path', text?, allowlistedPath? }` → `{added, updated, skippedDuplicates, invalid, total}`; `POST /api/proxies/healthcheck`; `GET /api/proxies` trả `source`, `importedAt`, `healthyCount`, `totalCount` nhưng không bao giờ trả password.
   - Campaign mặc định `proxyMode: 'auto'`; nếu catalog rỗng và không có env proxy → blocker `no_proxy` (hoặc confirm direct) để tránh chạy direct ngoài ý muốn.

### 5.2 Trạng thái "worker xanh" và onboarding sau khi có supervisor

- `workers` trong snapshot vẫn là source of truth; thêm `managedBy` + `heartbeatAt`.
- Onboarding steps derive từ runtime:
  1. `Control Server running` = HTTP 200 (luôn true khi thấy UI).
  2. `Redis connected` = `runtime.redis.state === 'ready'` (hoặc system.redis ready).
  3. `Worker online` = `workers.some(w => w.status !== 'disabled' && w.status !== 'draining' && heartbeatAge(w) < 20_000)`; hiển thị `0/1 local worker`; nếu chưa có → nút **Start local worker** gọi `/api/runtime/ensure`.
  4. `Proxy source` (tùy chọn) = catalog có >=1 healthy hoặc direct được chọn; nút **Import Desktop proxy.txt**.
  5. `First campaign` = campaign list có >=1 (refresh realtime, không fetch 1 lần).
- Bỏ auto-dismiss 3s + localStorage vĩnh viễn; chỉ ẩn khi user bấm "Hide" hoặc lưu theo `controllerId + app version`.
- Alert Redis chỉ hiện khi `runtime.redis.state !== 'ready'` thực sự; kèm nút Retry/Start managed Redis + chi tiết lỗi đã sanitize.

### 5.3 Phân công gợi ý cho 2 worker code

- **`tb-smart-core`:** `EngineSupervisor` (Redis managed, worker spawn/restart/log, ownership, shutdown), CLI `--role` + worker retry Redis + bỏ phantom jobs, sửa npm scripts cross-platform/start:local, proxy auto-import/dedupe/unified catalog/watcher, `QueueService` bỏ fallback linux + readiness gate, runtime API + snapshot/WS runtime, zod error details, schedule/campaign dispatch gate, security origin fix.
- **`tb-smart-ui`:** Onboarding derived + nút actions + không dismiss vĩnh viễn, runtime panel/alert Redis chính xác, EnrollmentWizard poll + start local worker + dynamic origin, Campaign form mặc định auto + Save & Start + blocker reason, Proxies hiển thị metadata/source/recheck/import desktop + dedupe feedback, Sessions quick create, Dashboard row click/detail hoặc bỏ button, Settings toggle/restart banner.

---

## 6. Acceptance criteria cho "không chạm bàn phím"

1. Máy Windows sạch (chỉ có repo + Node 22 + bundled Redis/Chrome hoặc auto-install) chạy **một lệnh** `npm run start:local` (hoặc mở app packaged) → controller lên, Redis managed ready, local worker online, dashboard mở tự đăng nhập cookie, onboarding xanh 4/4 mà không mở PowerShell/terminal thứ hai.
2. Đặt `%USERPROFILE%\Desktop\proxy.txt` dạng `host:port:user:pass` (trộn dòng lỗi/trùng) → dashboard Proxies hiển thị đúng tổng/healthy/invalid/duplicate, không lộ password; tạo campaign mới mặc định dùng proxy auto; chạy thử session thấy proxy lease tăng; import lại file không nhân đôi.
3. Kill worker process → supervisor tự spawn lại trong ≤10s, snapshot vẫn giữ Redis ready, không hiện alert Redis giả; kill/restart managed Redis → controller tự bật lại, worker reconnect/heartbeat lại, alert chỉ hiện đúng lúc Redis thực sự down và tự tắt khi hồi.
4. Kill controller → worker/Redis do controller spawn được dừng sạch (không orphan), hoặc nếu worker external thì vẫn sống và controller mới nhận lại; không kill tiến trình ngoài.
5. Tạo campaign từ UI: nhập URL → Save & Start trong 1 bước (hoặc quick launch) → job vào đúng queue platform (không fallback linux), có blocker rõ nếu thiếu worker/proxy; schedule không chạy campaign draft/completed, không vượt maxSessions/concurrency.
6. Worker chạy standalone (`trafficbot-worker-windows.exe` hoặc `node dist/main.js --role worker`) không tạo job rác tới `DEFAULT_URL`; `npm run worker` hoạt động trên cmd/PowerShell Windows.
7. Security check: trang lạ trên `127.0.0.1:5173` không mở được WS/đọc snapshot/gọi POST khi production (trừ khi bật `CONTROL_WEB_ORIGINS` rõ ràng); mutating request thiếu Origin bị từ chối nếu dùng cookie; password proxy không nằm plaintext trong Redis job.

---

## 7. Ghi chú kiểm chứng & giới hạn

- Audit read-only trên baseline `0f68f36`; không chạy test/session thật, không sửa code khác ngoài `docs/smart-audit.md`, không đọc/in commit secret hay file proxy thật.
- Về complaint "Worker connected khi workers online = 0": trong source hiện tại cả `Onboarding.tsx:26` và Dashboard đều đọc `counts.workers` (`ControlState.ts:65`), nên không lệch trong cùng một snapshot; nguyên nhân khả dĩ nhất là snapshot timeout trả state mặc định/trạng thái stale TTL 30s, worker `disabled/draining` vẫn bị đếm, hoặc cache UI trước đó. P1-1/P1-2 xử lý triệt để bằng runtime state + heartbeat-derived readiness.
- Về "alert Redis cũ": nguyên nhân rõ nhất trong code là `deadline(2500)` của snapshot trả state `redis: 'unavailable'` dù Redis ready khi `collect()` chậm (`ControlState.ts:14-21,27-39`), cộng với lỗi Redis bị nuốt và không có runtime diagnostics (P1-2).
