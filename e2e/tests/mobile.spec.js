// The whole path on phones, as most staff will use it: an employee reports a fault and adds a
// photo; a member of the department finds it in the Work queue, searches, picks it up from the
// list and resolves it; the employee rates it with the stars and closes it. Along the way the
// phone layout is checked: short ticket numbers, the queue's lanes on one row, the target beside
// Pick up, the work right under the description, and buttons large enough to tap.
import { devices, expect, test } from '@playwright/test';
import { api, apiLogin, description, signIn } from '../support/helpers.js';

const PHONE = devices['Pixel 7'];
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const box = async (locator) => (await locator.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };

test('on phones: report with a photo, pick up from the queue, resolve, rate and close', async ({
  page,
  browser,
}) => {
  // --- The employee reports it on a phone.
  await signIn(page, 'E2E-E5');
  await description(page).fill('The label printer at the pharmacy counter prints blank labels');
  await page.getByRole('textbox', { name: 'Where?' }).fill('Pharmacy counter 2');
  // Priority: suggested from the words (Normal here), and the employee raises it to High.
  const priority = page.getByRole('group', { name: /Priority/ });
  await expect(priority.getByRole('radio', { name: 'Normal' })).toBeChecked();
  await expect(priority).toContainText('suggested from your words');
  const high = priority.locator('label', { hasText: 'High' });
  expect((await box(high)).height).toBeGreaterThanOrEqual(44);
  await high.click();
  await expect(priority.getByRole('radio', { name: 'High' })).toBeChecked();
  await expect(page.getByRole('button', { name: 'Department', exact: true })).toContainText('IT');
  await page.getByRole('button', { name: 'Submit issue' }).click();
  await expect(page.locator('#receipt-title')).toContainText('Issue submitted');
  // Short numbers that can be read out over the phone.
  const number = (await page.locator('.receipt .ticket-number').textContent()).trim();
  expect(number).toMatch(/^TKT-\d{4,}$/);

  const employee = await apiLogin('E2E-E5');
  const { data: mine } = await api('GET', '/tickets?scope=mine', { token: employee });
  const ticket = mine.find((t) => t.number === number);
  expect(ticket.status).toBe('ASSIGNED');
  expect(ticket.priority).toBe('HIGH');

  // A photo added afterwards from the ticket page, with the same picker as the form.
  await page.goto(`/#/ticket/${ticket._id}`);
  await expect(page.locator('#ticket-title')).toHaveText(number);
  // The employee sees the priority they chose (the time targets stay with the department).
  await expect(
    page.locator('.ticket-head .badge.priority-high, .badges .priority-high'),
  ).toHaveText('High');
  await page.getByLabel('Add a file').setInputFiles({
    name: 'blank-label.png',
    mimeType: 'image/png',
    buffer: PNG,
  });
  await expect(page.getByRole('img', { name: 'blank-label.png' })).toBeVisible();

  // --- A member of IT's staff, also on a phone.
  const phone = await browser.newContext({ ...PHONE });
  const staff = await phone.newPage();
  await signIn(staff, 'E2E-IT2');
  await staff.locator('.bottombar').getByRole('link', { name: 'Work queue' }).click();
  await expect(staff.getByRole('heading', { name: 'Work queue' })).toBeVisible();
  await expect(staff.getByRole('button', { name: /Not picked/, pressed: true })).toBeVisible();
  // The lanes are one row of pills (none wrapped below the first), each tall enough to tap.
  const lanes = staff.locator('.q-lane');
  const firstLane = await box(lanes.first());
  for (const lane of await lanes.all()) {
    const { y, height } = await box(lane);
    expect(Math.abs(y - firstLane.y)).toBeLessThan(firstLane.height / 2);
    expect(height).toBeGreaterThanOrEqual(44);
  }
  await expect(staff.locator('.q-lane small').first()).toBeHidden();

  // Search finds it by number; the card shows the problem, place and who raised it.
  await staff.getByRole('searchbox').fill(number);
  await expect(staff.locator('.q-count')).toContainText(`match “${number}”`);
  const card = staff.locator('.q-item').filter({ hasText: number });
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('blank labels');
  await expect(card).toContainText('Pharmacy counter 2');
  await expect(card.locator('.priority-high')).toHaveText('High');
  await expect(card).toContainText('Ward Staff 5');
  await expect(card.locator('.q-state')).toHaveText('Not picked');
  // The next target sits beside Pick up, which is a full-size button.
  const pick = card.getByRole('button', { name: 'Pick up' });
  const due = await box(card.locator('.q-due'));
  const pickBox = await box(pick);
  expect(pickBox.height).toBeGreaterThanOrEqual(44);
  expect(Math.abs(due.y + due.height / 2 - (pickBox.y + pickBox.height / 2))).toBeLessThan(16);
  expect(due.x + due.width).toBeLessThanOrEqual(pickBox.x);

  // Sorting is kept after a reload; a search with no match says so.
  await staff.getByLabel('Sort').selectOption({ label: 'Oldest first' });
  await staff.reload();
  await expect(staff.getByLabel('Sort')).toHaveValue('oldest');
  await staff.getByRole('searchbox').fill('no such words anywhere');
  await expect(staff.getByText('No ticket in this list matches your search.')).toBeVisible();
  await staff.getByRole('button', { name: 'Clear search' }).click();
  await staff.getByRole('searchbox').fill(number);

  // Picked up from the list: it moves to Mine.
  await card.getByRole('button', { name: 'Pick up' }).click();
  await expect(staff.getByRole('status')).toContainText(`You picked up ${number}`);
  await staff.getByRole('button', { name: /Mine/ }).click();
  await expect(card.locator('.q-state')).toHaveText('In progress');
  await expect(card).toContainText('With IT Engineer 2');

  // The ticket page: the work comes straight after the description, before the details.
  await staff.getByRole('status').getByRole('link', { name: 'Open it' }).click();
  await expect(staff.locator('#ticket-title')).toHaveText(number);
  const work = await box(staff.locator('#work-title'));
  expect(work.y).toBeGreaterThan((await box(staff.locator('#description-title'))).y);
  expect(work.y).toBeLessThan((await box(staff.locator('#facts-title'))).y);
  // The employee's photo is in the description card.
  await expect(
    staff.locator('.description-panel').getByRole('img', { name: 'blank-label.png' }),
  ).toBeVisible();
  for (const name of ['Resolve, with a summary', 'Cancel ticket', 'Internal note']) {
    const { height } = await box(staff.getByRole('button', { name, exact: true }));
    expect(height, name).toBeGreaterThanOrEqual(44);
  }
  await staff.getByRole('button', { name: 'Resolve, with a summary' }).click();
  await staff
    .getByRole('textbox', { name: 'Resolve, with a summary' })
    .fill('Replaced the label roll and cleaned the print head.');
  await staff.getByRole('button', { name: 'Mark resolved' }).click();
  await expect(staff.getByText('Resolved – awaiting confirmation').first()).toBeVisible();
  await phone.close();

  // --- The employee rates it with the stars, on one row, and closes it.
  await page.goto('/#/mine');
  const mineCard = page.locator('li', { hasText: number }).first();
  await expect(mineCard).toContainText('Confirm it is fixed');
  await mineCard.getByRole('link').first().click();
  await expect(page.locator('#ticket-title')).toHaveText(number);
  const stars = page.locator('.star');
  await expect(stars).toHaveCount(5);
  const firstStar = await box(stars.first());
  expect(Math.abs((await box(stars.last())).y - firstStar.y)).toBeLessThan(firstStar.height / 2);
  expect(firstStar.height).toBeGreaterThanOrEqual(44);
  await page.getByRole('button', { name: '5 out of 5' }).click();
  await expect(page.locator('.star.lit')).toHaveCount(5);
  await page.getByRole('button', { name: '2 out of 5' }).click();
  await expect(page.locator('.star.lit')).toHaveCount(2);
  await page.getByRole('button', { name: '5 out of 5' }).click();
  await page.getByRole('button', { name: 'Yes, it is fixed – close ticket' }).click();
  await expect(page.getByText('Closed').first()).toBeVisible();
  const { data: closed } = await api('GET', `/tickets/${ticket._id}`, { token: employee });
  expect(closed.status).toBe('CLOSED');
  expect(closed.feedback.rating).toBe(5);

  // --- The rating is credited to whoever resolved it: on their own account page...
  const again = await browser.newContext({ ...PHONE });
  const resolver = await again.newPage();
  await signIn(resolver, 'E2E-IT2');
  await resolver.goto('/#/account');
  const ratingsCard = resolver.locator('.account-card', { hasText: 'Your ratings' });
  await expect(ratingsCard).toBeVisible();
  await expect(ratingsCard.getByRole('link', { name: number })).toBeVisible();
  await expect(resolver.locator('.account-score')).toContainText(/\d\.\d/);
  await again.close();

  // ...and among the admin's top-rated staff on the Reports page.
  const admin = await apiLogin('E2E-ADMIN');
  await page.addInitScript((value) => sessionStorage.setItem('ticket_token', value), admin);
  await page.goto('/#/reports');
  await page.reload();
  await page.getByRole('tab', { name: /Staff ratings/ }).click();
  await expect(page.locator('.rp-ratings')).toContainText('IT Engineer 2');
});
