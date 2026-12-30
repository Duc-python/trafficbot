## [2.1.0] - 2026-10-30

- **Web Control Center:** Add authenticated loopback Control API, live WebSocket telemetry and static web dashboard hosting from `web/dist`.
- **Durable Campaigns & Scheduling:** Add Redis-backed campaign execution, shared campaign/proxy capacity leases, circuit breakers, proxy pool allocator, and cron schedule runner.
- **Worker Session Timelines & Diagnostics:** Add structured session timelines, failure classification, bounded screenshot/DOM diagnostics, and real-time log streaming.
- **Fleet Enrollment & Signed Self-Updates:** Add worker enrollment tokens, ECDSA-signed release manifests, atomic binary replacement, and automatic rollback across Linux, Windows, and macOS.
- **CI & Packaging Hardening:** Add cross-platform Linux, Windows, and macOS verification workflows, dashboard test gates, and clean npm package file filtering.

## [2.1.0](https://github.com/Duc-python/trafficbot/compare/v2.0.1...v2.1.0) (2026-12-30)


### Features

* add npm publish workflow ([55f9203](https://github.com/Duc-python/trafficbot/commit/55f92036a43b526e5c1f663a80ea4e75a28a8f3e))
* **controller:** expose runtime auto-worker toggle and JSON error details ([6912c88](https://github.com/Duc-python/trafficbot/commit/6912c88f462bc4493b265dc4fd7549d82acada8d))
* **controller:** supervise local Redis/worker, auto-import proxies and one-command dashboard ([8de2460](https://github.com/Duc-python/trafficbot/commit/8de2460396c41ebd4eab627ed0b4854ae6e3bac2))
* one-command local automation for dashboard (Redis, worker, proxy import, browser) + smart UI integration ([9c328a7](https://github.com/Duc-python/trafficbot/commit/9c328a7733fa41fadced1f1a2e957fc5247702b9))
* **web:** add standalone web dashboard SPA replacing Tauri UI ([f415ead](https://github.com/Duc-python/trafficbot/commit/f415eada405c21717ab98641be11ec4f4e857a86))
* **web:** allow Vite dev server origins by default ([871d446](https://github.com/Duc-python/trafficbot/commit/871d4469964d4051e2da79431b6bbc7508f5bbcd))
* **web:** auto-login dashboard with HttpOnly loopback session cookie ([0f68f36](https://github.com/Duc-python/trafficbot/commit/0f68f3631d8c04b66c57fa09c1b9a7e2f5281af8))
* **web:** remove desktop app and serve web dashboard from controller ([f212f7e](https://github.com/Duc-python/trafficbot/commit/f212f7e6b15c6c8160ae5f0bda7ae082286ac1a3))
* **web:** replace Tauri desktop app with controller-hosted web dashboard ([c183982](https://github.com/Duc-python/trafficbot/commit/c183982fe87fae0e9d2df9b1b3948a5550452456))
* **web:** smart onboarding, quick-start campaign, live automation and proxy import ([cca6606](https://github.com/Duc-python/trafficbot/commit/cca6606cd943999351cd97359b58410974955a26))


### Bug Fixes

* **browser:** accept process.platform win32/darwin in local executable lookup ([c83d95f](https://github.com/Duc-python/trafficbot/commit/c83d95fa65d45d0ae608ca2ed0cbf6baad4ff138))
* **browser:** harden local executable fallback on Windows ([a04757b](https://github.com/Duc-python/trafficbot/commit/a04757ba7c284f5b28c0225f8bff3fc8ed0f99eb))
* **campaigns:** support large proxy pools with all-enabled selection ([fbb17ed](https://github.com/Duc-python/trafficbot/commit/fbb17edad12aeb0576b74d176098786bb670df76))
* **campaigns:** support large proxy pools with all-enabled selection ([28b4207](https://github.com/Duc-python/trafficbot/commit/28b4207bde09f255272a6a3d223522f44e16dd77))
* **controller:** clear stale worker heartbeats, redact log URLs and update import status ([a2cbd29](https://github.com/Duc-python/trafficbot/commit/a2cbd29aec91594e2ccbd120fd9bc924383eac84))
* **proxies:** fresh health sweeps, preserve live session health, BOM-safe parsing ([1fb6136](https://github.com/Duc-python/trafficbot/commit/1fb6136d7b5f5b771439d58a52540ec468ee3fb7))
* **runtime:** discover proxy.txt on OneDrive-redirected Desktop ([803765e](https://github.com/Duc-python/trafficbot/commit/803765e7fa48460c9d187aa4fdce1024c30b1f67))
* **runtime:** discover proxy.txt on OneDrive-redirected Desktop ([3ff4f59](https://github.com/Duc-python/trafficbot/commit/3ff4f59af4ca5158b5029e06c7954273db07e09e))
* **runtime:** keep local batch running when failure reporter throws ([6c1c8cc](https://github.com/Duc-python/trafficbot/commit/6c1c8ccfbb3b5ff957dc8d3b5f7fb300365711f2))
* **runtime:** stable local real runs ([90c7055](https://github.com/Duc-python/trafficbot/commit/90c70555e0ba35bf6744215a34c562690daff943))
* **updater:** perform atomic in-process binary replacement and release health port before worker restart ([bc3803a](https://github.com/Duc-python/trafficbot/commit/bc3803a28791b245897f77973aa815726d63c56b))


### Performance Improvements

* add file-backed proxy pool, rotation, health checks and runtime probe cache ([9043568](https://github.com/Duc-python/trafficbot/commit/9043568324e2b7dfc554f199064a6a25ca434804))
* file-backed proxy pool with rotation and health checks; runtime probe cache ([2dde75c](https://github.com/Duc-python/trafficbot/commit/2dde75c84d4537be55c0c716016bced001a50d8e))

## [2.0.1] - 2026-09-26

- **Publishing & Metadata:** Scope package to `@lucasveneno/trafficbot`, add Github repository link, and set `files` to `dist` for public npm registry release.
- **Docker Apple Silicon support:** Relax `RuntimeProfile.ts` validation to correctly allow Linux ARM environments to use the `linux-chrome` device adapter under Docker.
- **Cleanup:** Remove legacy `useragent/` fingerprint folder, debug logs, leftover debugging scripts, and unused files.

- Honor disabled referral simulation: direct sessions no longer inject random external referrers, which caused headed Chrome to block local navigation during live verification.
- Force persistent Chrome profiles to start with a controlled blank tab while preserving other browser preferences, preventing restored tabs from requesting sites before identity and navigation policy initialization.
- Bound reading, scrolling and contextual navigation by the session deadline so short sessions do not substantially overrun their configured duration.

- Replace independently randomized fingerprints and stealth plugin overrides with validated BrowserProfile values derived from the installed Chrome and native hardware.
- Add typed device catalogs, coherent UA/client hints, explicit stable-version providers, locale/timezone policy, and optional browser-proxied location lookup.
- Persist identity alongside Chrome cookies/storage/cache, rejecting incompatible environments or changed proxy geography.
- Add profile consistency, persistence, proxy transport, rendering, and header tests plus opt-in external fingerprint audit reports. Document native-runtime limitations.

- Separate reproducible package installation from browser provisioning; run Docker as an unprivileged user with writable volumes and role readiness.
- Await bounded Redis readiness, preserve reconnection, validate queue payloads, retain failed jobs, and propagate session errors after cleanup.
- Share session settings across modes; resolve random duration once and lock persistent profiles against concurrent writers.
- Restore browser sandbox/web security/site isolation; enforce exact-origin navigation and inspect HTTP responses.
- Handle SIGINT/SIGTERM, bounded worker drain/cancellation, finite local/producer exit, and single-count metrics.
- Remove infrastructure host ports and default credentials; configure optional Tor explicitly without management listeners.
- Make host IP telemetry opt-in, bounded, cached, and correctly labeled; reject unsupported proxy geolocation matching.
- Untrack generated dependencies/profiles without deleting local data, retain lockfile, and add artifact and CI verification gates.
- Update compatible dependencies; add ESLint and production-schema, Redis, lifecycle, browser, telemetry, and profile-lock regression tests.

# Changelog

All notable changes to this project will be documented in this file.

## [2.0.0] - 2026-03-02

### Added

- New Layered Architecture (Domain, Application, Infrastructure, Interface).
- TypeScript support with strict type checking.
- Zod-based configuration validation with environment variable support.
- Structured JSON logging using Winston.
- `PuppeteerStealthEngine` integration for advanced bot detection bypass.
- User-Agent rotation service.
- Multi-stage production-ready Dockerfile.
- `docker-compose.yml` with Tor proxy pool integration.
- `.env.example` for secure configuration management.
- Automated browser binary provisioning via `scripts/download-browsers.ts`.
- Bare-metal Linux system dependency automation via `scripts/setup-linux.sh`.
- **Advanced Fingerprinting**: Dynamic WebGL/Canvas randomization and hardware spoofing.
- **Human Behavior Simulation**: Smooth scrolling and randomized mouse movements.
- **Modern UA Module**: Curated Chrome 140+ database with auto-randomization.

### Changed

- Refactored entire codebase from monolithic `index.js` to modular TypeScript structure.
- Migrated browser automation engine from `nightmare` (obsolete) to `puppeteer`.
- Updated concurrency model to support scalable, independent browser sessions.
- Improved security by removing CLI-passed secrets and enabling non-privileged Docker users.
- Redesigned navigation logic to include stealth-focused behavioral patterns.

### Removed

- Legacy `index.js` monolithic script.
- Committed `node_modules` (anti-pattern).
- Obsolete `nightmare` and `minimist` dependencies.
- Insecure certificate error ignoring by default.
- Unstructured `log.txt` and `_config.yml`.
