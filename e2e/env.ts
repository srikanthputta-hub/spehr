/**
 * Addresses and the fixed time of the end-to-end suite. No address here is a real service: the browser's Supabase host
 * does not exist (every request to it is answered by e2e/fixtures.ts), and the app server gets a mock on localhost.
 */
export const APP_PORT = Number(process.env.E2E_PORT ?? 4173);
/** Not a port that fetch refuses (4190 is one): the app server could not reach the mock. */
export const SERVER_MOCK_PORT = Number(process.env.E2E_MOCK_PORT ?? 4174);
export const APP_URL = `http://localhost:${APP_PORT}`;
export const SERVER_MOCK_URL = `http://127.0.0.1:${SERVER_MOCK_PORT}`;
export const SUPABASE_HOST = "supabase.e2e.test";
export const SUPABASE_URL = `http://${SUPABASE_HOST}`;

/**
 * Where the clocks of the browser and the app server start: just after the moment the dashboard fixtures in src were
 * taken. Not at 22:33:00 itself: the Site Manager page rounds the time to a tenth of an hour, and rounds up there.
 */
export const NOW = "2026-12-21T22:34:30.000Z";
