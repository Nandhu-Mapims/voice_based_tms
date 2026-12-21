// What a ward phone does to the intake (plan Phase 10, browser layer): a refresh, a dropped
// connection, a response lost on a slow network, and a session that ends while typing. The draft
// survives each one, and a resubmission never creates a second ticket.
import { expect, test } from '@playwright/test';
import { PASSWORD } from '../support/env.js';
import { api, apiLogin, description, myTickets, signIn } from '../support/helpers.js';

const submit = (page) => page.getByRole('button', { name: 'Submit issue' });
const receipt = (page) => page.locator('#receipt-title');

test('a refresh keeps the unsent issue', async ({ page }) => {
  await signIn(page, 'E2E-E5');
  await description(page).fill('The wall clock in ward 5 has stopped');
  await expect(page.getByText('Draft saved on this device.')).toBeVisible();
  await page.reload();
  await expect(description(page)).toHaveValue('The wall clock in ward 5 has stopped');
});

test('offline submit keeps the draft; back online it is sent once', async ({ page, context }) => {
  await signIn(page, 'E2E-E5');
  await description(page).fill('The nurse call bell in room 12 does not ring');
  await context.setOffline(true);
  await submit(page).click();
  await expect(page.getByRole('alert')).toContainText('Could not reach the server');
  await expect(description(page)).toHaveValue('The nurse call bell in room 12 does not ring');
  await context.setOffline(false);
  await submit(page).click();
  await expect(receipt(page)).toContainText('Issue submitted');
  const tickets = await myTickets(await apiLogin('E2E-E5'));
  expect(tickets.filter((t) => t.description.includes('nurse call bell'))).toHaveLength(1);
});

test('a lost response on a slow connection does not create a second ticket', async ({ page }) => {
  await signIn(page, 'E2E-E6');
  await description(page).fill('The barcode scanner at the lab counter is not reading');
  // The server stores the ticket, but the reply never reaches the phone.
  let dropped = false;
  await page.route('**/api/tickets', async (route) => {
    if (route.request().method() !== 'POST' || dropped) return route.continue();
    dropped = true;
    await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.abort('connectionreset');
  });
  await submit(page).click();
  await expect(page.getByRole('alert')).toContainText('Could not reach the server');
  await submit(page).click();
  await expect(receipt(page)).toContainText('Issue submitted');
  const tickets = await myTickets(await apiLogin('E2E-E6'));
  expect(tickets.filter((t) => t.description.includes('barcode scanner'))).toHaveLength(1);
});

test('when the session ends, the draft waits for the next sign-in', async ({ page }) => {
  await signIn(page, 'E2E-E1');
  await description(page).fill('The patient monitor in ICU bed 4 shows no SpO2');
  // A password change elsewhere ends every session of this account.
  const token = await apiLogin('E2E-E1');
  const newPassword = `${PASSWORD} changed`;
  const changed = await api('POST', '/auth/change-password', {
    token,
    body: { currentPassword: PASSWORD, newPassword },
  });
  expect(changed.status).toBe(200);

  await submit(page).click();
  await expect(page.getByText('Your session has ended')).toBeVisible();
  await signIn(page, 'E2E-E1', newPassword);
  await expect(description(page)).toHaveValue('The patient monitor in ICU bed 4 shows no SpO2');
  await submit(page).click();
  await expect(receipt(page)).toContainText('Issue submitted');
  // Put the password back for the other tests.
  const again = await apiLogin('E2E-E1', newPassword);
  await api('POST', '/auth/change-password', {
    token: again,
    body: { currentPassword: newPassword, newPassword: PASSWORD },
  });
});
