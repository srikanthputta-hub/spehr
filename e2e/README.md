# End-to-end smoke suite

```
npm run test:e2e                       # builds the app, then runs everything
E2E_SKIP_BUILD=1 npm run test:e2e      # reuses the last build in .e2e-app; not after changing src/
npm run test:e2e -- chart --headed     # one file, watching
E2E_A11Y_STRICT=1 npm run test:e2e     # serious and critical accessibility findings fail the run
npm run typecheck:e2e
SHOTS_DIR=/tmp/shots npm run shots      # pictures of every screen with a full census; SHOTS_ONLY=chart for some
```

The app is the production build on plain Node. Everything behind it is mocked, and no request leaves the machine:

- **Browser to Supabase**: `page.route` answers from `mock/backend.ts`, a small in-memory PostgREST over the tables in
  `mock/data.ts`. Each test gets its own copy as `backend`: change `backend.tables` before opening a page, read
  `backend.writes` after, or `backend.hold("patients")` to keep a table loading.
- **App server to Supabase** (Network Analytics): the same mock over HTTP, started by `global-setup.ts`, with the
  dashboard fixtures from `src/components/network-dashboard`. It is shared, so writes there are not kept.
- **Time**: the browser clock starts at 21 Dec 2026, 22:34 UTC, in New York.

Every test also fails on a console error, an uncaught exception or rejection, or a request that nothing mocks.

Accessibility findings go to `e2e-results/a11y/*.json`. Features that are not on main yet are `test.fixme` with a
comment naming the feature: when it lands, remove the `.fixme`.

The browser is `E2E_CHROMIUM` if set, then `/opt/pw-browsers/chromium` outside CI, then Playwright's own
(`npx playwright install chromium`).
