// Voice intake on a phone (plan Phase 10, browser layer): record with the fake microphone, check
// and edit the transcript, submit; the 28-second cap; a refused microphone; Sarvam failing. In
// every failure the employee can still type the issue and submit it.
import { expect, test } from '@playwright/test';
import { TRANSCRIPT } from '../support/env.js';
import { api, apiLogin, description, myTickets, sarvamMode, signIn } from '../support/helpers.js';

const record = (page) => page.getByRole('button', { name: /Record issue/ });
const stop = (page) => page.getByRole('button', { name: /Stop/ });
const voiceStatus = (page) => page.locator('.voice-box [role=status]');
const submit = (page) => page.getByRole('button', { name: 'Submit issue' });

test.afterEach(() => sarvamMode('ok'));

test('record, check and edit the transcript, then submit', async ({ page }) => {
  await signIn(page, 'E2E-E1');
  await record(page).click();
  await expect(page.getByText(/Recording… \d+ of 28 seconds/)).toBeVisible();
  await page.waitForTimeout(1500);
  await stop(page).click();
  await expect(voiceStatus(page)).toHaveText('Text added below. Please check it.');
  await expect(description(page)).toHaveValue(TRANSCRIPT);

  await description(page).fill(`${TRANSCRIPT}, the paper light is blinking`);
  await page.getByLabel(/Where/).fill('Ward 3 nurses station');
  await submit(page).click();
  await expect(page.locator('#receipt-title')).toContainText('Issue submitted');

  const token = await apiLogin('E2E-E1');
  const [row] = await myTickets(token);
  const { data: ticket } = await api('GET', `/tickets/${row._id}`, { token });
  expect(ticket.source).toBe('VOICE');
  expect(ticket.description).toContain('paper light is blinking');
});

test('recording stops by itself at 28 seconds', async ({ page }) => {
  await page.clock.install();
  await signIn(page, 'E2E-E2');
  await record(page).click();
  await page.waitForTimeout(1500); // real audio for the server's minimum length
  await page.clock.fastForward('00:29');
  await expect(stop(page)).toBeHidden();
  await expect(voiceStatus(page)).toHaveText('Text added below. Please check it.');
  await expect(description(page)).toHaveValue(TRANSCRIPT);
});

test('a refused microphone leaves typing open', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () =>
      Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
  });
  await signIn(page, 'E2E-E3');
  await record(page).click();
  await expect(voiceStatus(page)).toContainText('Microphone permission was refused');
  await description(page).fill('The suction machine in theatre 2 is not working');
  await submit(page).click();
  await expect(page.locator('#receipt-title')).toContainText('Issue submitted');
});

test('when Sarvam fails, the employee is told to type and can submit', async ({ page }) => {
  await sarvamMode('error');
  await signIn(page, 'E2E-E4');
  await record(page).click();
  await page.waitForTimeout(1500);
  await stop(page).click();
  await expect(voiceStatus(page)).toContainText(/type the issue/);
  await expect(description(page)).toHaveValue('');
  await description(page).fill('The computer in the pharmacy will not start');
  await submit(page).click();
  await expect(page.locator('#receipt-title')).toContainText('Issue submitted');
});
