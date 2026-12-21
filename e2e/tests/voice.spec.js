// Voice intake on a phone (plan Phase 10, browser layer): record with the fake microphone, check
// and edit the transcript, submit; long recordings in pieces and the 2-minute cap; a refused
// microphone; Sarvam failing. In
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
  await expect(page.getByText(/Recording… \d:\d\d of 2:00/)).toBeVisible();
  await page.waitForTimeout(1500);
  await stop(page).click();
  await expect(voiceStatus(page)).toHaveText('Text added below. Please check it.');
  await expect(description(page)).toHaveValue(TRANSCRIPT);
  // The place in the transcript fills "Where?" by itself.
  await expect(page.getByLabel(/Where/)).toHaveValue('Ward 3');
  await expect(page.locator('#where-auto')).toBeVisible();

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

test('a long recording is sent in pieces, joined in order, and stops at 2 minutes', async ({
  page,
}) => {
  await page.clock.install();
  await signIn(page, 'E2E-E2');
  await record(page).click();
  await page.waitForTimeout(1500); // real audio for the server's minimum length
  // Past 25 seconds the first piece is transcribed while the employee keeps talking.
  await page.clock.fastForward('00:26');
  await expect(description(page)).toHaveValue(TRANSCRIPT);
  await expect(stop(page)).toBeVisible();
  await page.waitForTimeout(1500);
  await page.clock.fastForward('01:40');
  await expect(stop(page)).toBeHidden();
  await expect(voiceStatus(page)).toHaveText('Text added below. Please check it.');
  await expect(description(page)).toHaveValue(`${TRANSCRIPT} ${TRANSCRIPT}`);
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

test('staff can speak a reply on the ticket page', async ({ page }) => {
  const employee = await apiLogin('E2E-E5');
  const { data: ticket } = await api('POST', '/tickets', {
    token: employee,
    body: { description: 'The computer in the dialysis unit is not starting at all' },
  });
  const staff = await apiLogin('E2E-IT1');
  await api('POST', `/tickets/${ticket._id}/actions`, { token: staff, body: { action: 'TAKE' } });

  await signIn(page, 'E2E-IT1');
  await page.goto(`/#/ticket/${ticket._id}`);
  await page.getByRole('button', { name: 'Speak', exact: true }).click();
  await page.waitForTimeout(1500);
  await stop(page).click();
  const reply = page.getByRole('textbox', { name: 'Reply to the employee' });
  await expect(reply).toHaveValue(TRANSCRIPT);
  await reply.fill(`${TRANSCRIPT} – we are sending someone now`);
  await page.getByRole('button', { name: 'Send reply' }).click();
  // The box empties once the server has saved the reply.
  await expect(reply).toHaveValue('');

  const { data: seen } = await api('GET', `/tickets/${ticket._id}`, { token: employee });
  expect(seen.messages.at(-1)).toMatchObject({
    kind: 'REPLY',
    body: `${TRANSCRIPT} – we are sending someone now`,
  });
});
