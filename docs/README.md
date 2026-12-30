# Trafficbot documentation

Start with the root [README](../README.md) for Docker, configuration and worker commands, or the [web dashboard guide](web-dashboard.md) for running the controller UI, building `web/` and connecting workers.

## Current guides

- [Web dashboard](web-dashboard.md): loopback dashboard, controller token, static hosting and worker setup.
- [Browser profiles](browser-profiles.md): coherent identity, persistence, supported engines and fingerprint audits.
- [Campaign execution](campaign-execution.md): targets, dispatch, scheduling, shared capacity and proxy pools.
- [Session visibility](session-visibility.md): timelines, linked logs, failure screenshots and retention.
- [Release signing](release-signing.md): worker fleet signing keys and provenance.
- [Contributor instructions](../AGENTS.md): repository boundaries, validation and local-state handling.

## Layout and local state

`src/` holds the controller and execution backend; `web/` holds the React web dashboard served from `web/dist`; `scripts/` holds build/release/verification commands; colocated `*.test.ts` files cover backend behavior. Platform updater fixtures also live in `test/integration/`.

Generated outputs belong in `dist/` and `web/dist`. Browser state belongs in `sessions/`, logs in `logs/`, and private local tooling/signing files in `.local/`. Keep `.env` private and use `.env.example` as the committed configuration template. Do not delete persisted user sessions or signing keys during routine cleanup.

## Historical reports

[Archived reports](archive/) record findings and implementation claims at the time they were written. Dates, versions, temporary screenshot paths and platform status there may no longer describe the current app. Current guides take precedence.

Release readiness still requires clean-install checks, platform smoke tests and configured signing.
