// Ports and addresses shared by the Playwright config, the global setup and the tests.
export const API_PORT = Number(process.env.E2E_API_PORT ?? 2199);
export const APP_PORT = Number(process.env.E2E_APP_PORT ?? 5199);
export const SARVAM_PORT = Number(process.env.E2E_SARVAM_PORT ?? 2198);
export const APP_URL = `http://localhost:${APP_PORT}`;
export const API_URL = `http://localhost:${API_PORT}/api`;
export const SARVAM_URL = `http://localhost:${SARVAM_PORT}`;
export const MONGO_URI = process.env.E2E_MONGO_URI ?? 'mongodb://127.0.0.1:27017/vts_e2e';
// Every test account uses this password; the database is thrown away after each run.
export const PASSWORD = 'e2e browser pass 1';
export const DEFAULT_PASSWORD = 'e2e-default-1';
export const TRANSCRIPT = 'The printer in ward 3 is not printing';

export function assertThrowaway(uri) {
  const name = new URL(uri).pathname.replace(/^\//, '');
  if (!/e2e/i.test(name))
    throw new Error(
      `E2E_MONGO_URI must name a throwaway database containing "e2e" (got "${name}")`,
    );
}
