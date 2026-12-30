# Smart QA fixes (P2 + edge case)

Nguồn: `docs/smart-qa-report.md` (merge `origin/docs/smart-qa` @ `9605ad7`).
Fix commit: `a2cbd29` trên `feat/smart-core` (PR #4).

| Finding | Fix | Commit | Bằng chứng |
| --- | --- | --- | --- |
| **P2-1** stale worker online ~30s trên Windows sau disable/kill | `WorkerSupervisor` nhận `hostname` + callback `removeWorker(workerId)` và xoá key `traffic:workers:<hostname>-<pid>` sau mỗi lần child exit (disable, kill/crash, shutdown) trước khi resolve stop/restart; controller nối callback `QueueService.getRedis().del(...)`. `WorkerRegistry.getAvailableWorkers` lọc bỏ worker có `heartbeatAt` cũ hơn TTL 30s. `POST /api/automation/auto-worker` giờ `await refresh()` trước khi trả response để `counts.workers` cập nhật ngay. | `a2cbd29` | Unit: `LocalServices.test.ts` (removeWorker `host-a-401`/`testhost-777`, stale heartbeat filter). Smoke độc lập (`4793`/`6393`): disable → `counts.workers=0`, `/api/workers=[]` ngay; enable → 1 worker; kill PID `38056` → restart PID `21280`, `restarts=1`, `/api/workers` chỉ còn đúng 1 worker. |
| **P2-2** `automation.proxyImport` không cập nhật khi `POST /api/proxies/import-local` | `LocalServices.recordProxyImport(result)` cập nhật `proxyState` (`file, imported, skipped, total, at`) cho cả auto-import và import thủ công; `ControlServer` nhận option `recordProxyImport`, gọi sau khi import thành công và `await refresh()` trước khi trả JSON; controller nối callback từ `LocalServices`. | `a2cbd29` | Unit: `ControlServer.test.ts` `updates automation proxyImport after manual import-local`; `LocalServices.test.ts` `recordProxyImport`. Smoke: import file mới → `automation.proxyImport` = `1/0/1` với `file` mới và `at` mới; import lại → `0/1/1` và `at` đổi tiếp. |
| **P2-3** log stdout worker lộ URL query string vào `/api/logs`/`dashboard.log` | Thêm `src/infrastructure/logging/redact.ts` (`redactUrl`, `redactUrls`): bỏ userinfo, query string và fragment, giữ scheme/host/path và không phá JSON quote/field xung quanh. Áp dụng tại `WorkerSupervisor.logOutput` (mọi stdout/stderr worker), `TrafficOrchestrator` (`finalUrl` + error message/stack) và `GenericBehavior` (`clickResult.href`). | `a2cbd29` | Unit: `redact.test.ts`; `LocalServices.test.ts` worker output line chứa `http://alice:pw@host.test:8080/path?token=abc#frag` → log chỉ còn `http://host.test:8080/path`, JSON parse vẫn giữ `id/status/note`. Smoke: `/api/logs` không chứa query token/password (`logLeak=False`). |
| **Edge** launcher chỉ check `dist/controller.js` + `web/dist/index.html` | `scripts/start-dashboard.cjs` `buildPlan` yêu cầu đủ cả `dist/controller.js` và `dist/main.js`; thiếu bất kỳ artifact nào sẽ chạy `npm run build`; web vẫn check `web/dist/index.html` + `web/node_modules` cho `ci`. | `a2cbd29` | Unit: `DashboardLauncher.test.ts` thêm case thiếu `main.js`/`controller.js` đều sinh bước `Build backend`. |

## Kiểm chứng đã chạy (sau fix)

- `npm run build`, `npm run build:web`, `npm run lint`, `npm --prefix web run lint` (chỉ warning có sẵn), `npm --prefix web test -- --run` (**52/52**), `npm run check:artifacts`.
- `RUN_CONTROL_TESTS=1 npx jest --runInBand ControlServer.test.ts` (**16/16**).
- `npx jest --runInBand src/infrastructure/runtime/LocalServices.test.ts src/infrastructure/runtime/DashboardLauncher.test.ts src/infrastructure/logging/redact.test.ts src/infrastructure/config/config.test.ts src/application/proxies/ProxyList.test.ts src/application/proxies/ProxyAllocator.test.ts` (**66 passed, 1 skipped**).
- Smoke cô lập bằng `npm run dashboard` với `CONTROL_PORT=4793`, `REDIS_URL=redis://127.0.0.1:6393`, `PROXY_IMPORT_FILE`/`SESSIONS_DATA_DIR`/`TRAFFICBOT_CONTROL_DIR` tạm, `AUTO_OPEN_BROWSER=false`:
  `SMOKE_QA_FIXES_OK port=4793 redis6393Pid=35116 firstPid=37536 enabledPid=38056 newPid=21280 restarts=1 workersAfterDisable=0 countsAfterDisable=0 workersAfterKill=1 proxyImportAfterManual=1/0/1 proxyImportAfterRepeat=0/1/1 uiOk=True logLeak=False workerDead=True controllerDown=True redisAliveAfter=True`.
  Đã dọn controller/worker/Redis `6393` và toàn bộ temp; không dùng `6379/4782/4792/6392`.

## Còn lại

- Các giới hạn QA đã nêu (full backend suite cần Redis/browser/Android opt-in, Ctrl+C thật trên Windows console, macOS/Linux) chưa chạy trong đợt fix này.
- Không còn finding P2/edge trong phạm vi backend của task; PR #4 chưa merge theo yêu cầu.
