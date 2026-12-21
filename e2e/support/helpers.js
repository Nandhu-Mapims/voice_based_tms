import { expect } from '@playwright/test';
import { API_URL, PASSWORD, SARVAM_URL } from './env.js';

/** Calls the API directly (for setup and checks that are not what the test is about). */
export async function api(method, path, { token, body } = {}) {
  const response = await fetch(`${API_URL}${path}`, {
    method,
    headers: {
      ...(token && { authorization: `Bearer ${token}` }),
      ...(body && { 'content-type': 'application/json' }),
    },
    body: body && JSON.stringify(body),
  });
  return { status: response.status, data: await response.json().catch(() => null) };
}

export async function apiLogin(employeeId, password = PASSWORD) {
  const { status, data } = await api('POST', '/auth/login', { body: { employeeId, password } });
  expect(status, `sign-in for ${employeeId}`).toBe(200);
  return data.token;
}

export const myTickets = async (token) => (await api('GET', '/tickets?scope=mine', { token })).data;

export async function sarvamMode(mode) {
  await fetch(`${SARVAM_URL}/__mode`, { method: 'POST', body: JSON.stringify({ mode }) });
}

/** Signs in through the form and waits for the intake page (or the given heading). */
export async function signIn(page, employeeId, password = PASSWORD) {
  await page.goto('/');
  await page.getByLabel('Employee ID').fill(employeeId);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.locator('header .who')).toContainText(employeeId);
}

export const description = (page) => page.getByRole('textbox', { name: /What happened/ });
