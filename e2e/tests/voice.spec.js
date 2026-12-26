// Voice intake on a phone (plan Phase 10, browser layer): record with the fake microphone, check
// and edit the transcript, submit; long recordings in pieces and the 2-minute cap; a refused
// microphone; Sarvam failing. In
// every failure the employee can still type the issue and submit it.
import { expect, test } from '@playwright/test';
import { TRANSCRIPT } from '../support/env.js';
import { api, apiLogin, description, myTickets, sarvamMode, signIn } from '../support/helpers.js';

const record = (page) => page.getByRole('button', { name: /Record issue/ });
// The intake form's round button pauses; the ticket page's Speak button stops.
const stop = (page) => page.getByRole('button', { name: /^(Pause|Stop)/ });
const voiceStatus = (page) => page.locator('.voice-box [role=status]');
const submit = (page) => page.getByRole('button', { name: 'Submit issue' });

test.afterEach(() => sarvamMode('ok'));

test('record, check and edit the transcript, then submit', async ({ page }) => {
  await signIn(page, 'E2E-E1');
  await record(page).click();
  await expect(page.getByText(/Listening…/)).toBeVisible();
  await expect(page.getByText(/^\d:\d\d \/ 2:00$/)).toBeVisible();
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

test('staff can speak the resolution on the ticket page', async ({ page }) => {
  const employee = await apiLogin('E2E-E5');
  const { data: ticket } = await api('POST', '/tickets', {
    token: employee,
    body: { description: 'The computer in the dialysis unit is not starting at all' },
  });
  const staff = await apiLogin('E2E-IT1');
  await api('POST', `/tickets/${ticket._id}/actions`, { token: staff, body: { action: 'TAKE' } });

  await signIn(page, 'E2E-IT1');
  await page.goto(`/#/ticket/${ticket._id}`);
  // Language is detected automatically: there is no language box any more.
  await expect(page.getByRole('combobox', { name: /language/i })).toHaveCount(0);
  // Once work has started: resolve first, cancel beside it, the internal note last.
  await expect(page.locator('.work-buttons button')).toHaveText([
    'Resolve, with a summary',
    'Cancel ticket',
    'Internal note',
  ]);
  await page.getByRole('button', { name: 'Resolve, with a summary' }).click();
  await page.getByRole('button', { name: 'Speak', exact: true }).click();
  // While recording, the Stop button and its time are readable.
  await expect(stop(page)).toHaveText(/Stop · \d:\d\d \/ 2:00/);
  await page.waitForTimeout(1500);
  await stop(page).click();
  const resolution = page.getByRole('textbox', { name: 'Resolve, with a summary' });
  await expect(resolution).toHaveValue(TRANSCRIPT);
  await resolution.fill(`${TRANSCRIPT} – replaced the power cable`);
  await page.getByRole('button', { name: 'Mark resolved' }).click();
  await expect(page.getByText('Resolved – awaiting confirmation').first()).toBeVisible();

  const { data: seen } = await api('GET', `/tickets/${ticket._id}`, { token: employee });
  expect(seen.status).toBe('RESOLVED');
  expect(seen.messages.at(-1)).toMatchObject({
    kind: 'RESOLUTION',
    body: `${TRANSCRIPT} – replaced the power cable`,
  });
});

test('the department hears the recording and can cancel a ticket with a remark', async ({
  page,
  browser,
}) => {
  await signIn(page, 'E2E-E4');
  await record(page).click();
  await page.waitForTimeout(1500);
  await stop(page).click();
  await expect(description(page)).toHaveValue(TRANSCRIPT);
  await submit(page).click();
  await expect(page.locator('#receipt-title')).toContainText('Issue submitted');
  const [row] = await myTickets(await apiLogin('E2E-E4'));

  const staff = await apiLogin('E2E-IT1');
  const { data: ticket } = await api('GET', `/tickets/${row._id}`, { token: staff });
  expect(ticket.recordings).toHaveLength(1);
  // The stand-in gave word timings (0.15 s a word), kept with the recording.
  expect(ticket.recordings[0].words.map((w) => w.text).join(' ')).toBe(TRANSCRIPT);
  // Only someone who may open the ticket gets the audio.
  const other = await apiLogin('E2E-E6');
  const path = `/tickets/${row._id}/recordings/${ticket.recordings[0].id}`;
  expect((await api('GET', path, { token: other })).status).toBe(404);

  await api('POST', `/tickets/${row._id}/actions`, {
    token: staff,
    body: { action: 'NOTE', text: 'Checked the cable at the nurses station' },
  });

  const desk = await browser.newContext();
  const tech = await desk.newPage();
  await signIn(tech, 'E2E-IT1');
  await tech.goto(`/#/ticket/${row._id}`);
  // On the right: internal notes where the routing explanation was.
  await expect(tech.getByRole('heading', { name: 'Internal notes' })).toBeVisible();
  await expect(tech.getByText('Checked the cable at the nurses station')).toBeVisible();
  await expect(tech.getByText('How this ticket was routed')).toHaveCount(0);
  const transcript = tech.locator('.transcript');
  await expect(transcript).toContainText(TRANSCRIPT);
  // The department's page: description with the recording, then the work; no Files or History.
  for (const heading of ['Files', 'History'])
    await expect(tech.getByRole('heading', { name: heading, exact: true })).toHaveCount(0);
  // Reply, questions, added information and transfers are gone from this page.
  for (const name of ['Reply to the employee', 'Ask the employee a question'])
    await expect(tech.getByRole('button', { name })).toHaveCount(0);
  await expect(tech.getByText('Transfer to another department')).toHaveCount(0);

  // The waveform comes from the audio itself, so the player is ready once it is decoded.
  const play = tech.getByRole('button', { name: 'Play the recording' });
  await expect(play).toBeEnabled({ timeout: 10_000 });
  const bars = await tech
    .locator('.waveform-bars span')
    .evaluateAll((spans) => new Set(spans.map((s) => s.style.height)).size);
  expect(bars, 'bars of different heights').toBeGreaterThan(3);

  // Seeking moves the highlight: 0.5 s is the fourth word.
  const seek = tech.getByRole('slider', { name: 'Position in the recording' });
  await seek.focus();
  for (let i = 0; i < 10; i += 1) await tech.keyboard.press('ArrowRight');
  await expect(transcript.locator('.spoken')).toHaveText(TRANSCRIPT.split(' ')[3]);
  await expect(tech.locator('.audio-time')).toHaveText(/^0:00 \/ 0:0\d$/);

  await tech.getByLabel('Speed').selectOption('1.5');
  await play.click();
  await expect(tech.getByRole('button', { name: 'Pause' })).toBeVisible();
  expect(await tech.locator('.audio-player audio').evaluate((a) => a.playbackRate)).toBe(1.5);
  // It plays to the end and stops by itself.
  await expect(play).toBeVisible({ timeout: 10_000 });
  await expect(tech.getByText('The recording could not be played.')).toHaveCount(0);

  await expect(tech.locator('.work-buttons button')).toHaveText(['Start work', 'Cancel ticket']);
  const [start, cancel] = await tech
    .locator('.work-buttons button')
    .evaluateAll((buttons) => buttons.map((b) => b.getBoundingClientRect().width));
  expect(Math.abs(start - cancel), 'the two buttons are the same size').toBeLessThan(2);
  await tech.getByRole('button', { name: 'Cancel ticket' }).click();
  await tech
    .getByRole('textbox', { name: /Remarks for the employee/ })
    .fill('Raised by mistake, the printer was switched off');
  await tech.getByRole('button', { name: 'Cancel this ticket' }).click();
  await expect(tech.getByText('Cancelled').first()).toBeVisible();
  await desk.close();

  const { data: cancelled } = await api('GET', `/tickets/${row._id}`, {
    token: await apiLogin('E2E-E4'),
  });
  expect(cancelled.status).toBe('CANCELLED');
});
