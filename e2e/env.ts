/**
 * Addresses and the fixed time of the end-to-end suite. No address here is a real service: the browser's Supabase host
 * does not exist (every request to it is answered by e2e/fixtures.ts), and the app server gets a mock on localhost.
 */
export const APP_PORT = Number(process.env.E2E_PORT ?? 4173);
export const SERVER_MOCK_PORT = Number(process.env.E2E_MOCK_PORT ?? 4174);
export const APP_URL = `http://localhost:${APP_PORT}`;
export const SERVER_MOCK_URL = `http://127.0.0.1:${SERVER_MOCK_PORT}`;
export const SUPABASE_HOST = "supabase.e2e.test";
export const SUPABASE_URL = `http://${SUPABASE_HOST}`;

/** The browser clock starts here in every test. The dashboard fixtures in src are frozen at the same moment. */
export const NOW = "2026-12-21T22:33:00.000Z";
