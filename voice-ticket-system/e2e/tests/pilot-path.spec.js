// The pilot's main path end to end (plan Phase 10): an employee reports a printer fault on a
// phone, it reaches the IT HoD at once, the HoD starts and resolves it on a desktop, and the
// employee rates and confirms the fix, which closes the ticket.
import { devices, expect, test } from '@playwright/test';
import { api, apiLogin, description, myTickets, signIn } from '../support/helpers.js';

test('employee → IT HoD → resolved → confirmed and closed', async ({ page, browser }) => {
  await signIn(page, 'E2E-E2');
  await description(page).fill('The printer in ward 3 is not printing, paper jam light is on');
  await page.getByRole('button', { name: 'Submit issue' }).click();
  await expect(page.locator('#receipt-title')).toContainText('Issue submitted');
  await expect(page.getByText(/Sent to/).locator('..')).toContainText('IT');

  const employeeToken = await apiLogin('E2E-E2');
  const ticket = (await myTickets(employeeToken)).find((t) => t.description.includes('paper jam'));
  expect(ticket.status).toBe('ASSIGNED');

  const desk = await browser.newContext({ ...devices['Desktop Chrome'] });
  const hod = await desk.newPage();
  await signIn(hod, 'E2E-HOD-IT');
  await hod.goto('/#/queue');
  await expect(hod.getByText(ticket.number)).toBeVisible();
  await hod.getByText(ticket.number).click();
  await hod.getByRole('button', { name: 'Acknowledge and start work' }).click();
  await hod.getByRole('button', { name: 'Resolve, with a summary' }).click();
  await hod
    .getByRole('textbox', { name: 'Resolve, with a summary' })
    .fill('Cleared the paper jam and replaced the roller.');
  await hod.getByRole('button', { name: 'Mark resolved' }).click();
  await expect(hod.getByText('Resolved – awaiting confirmation').first()).toBeVisible();
  await desk.close();

  await page.goto(`/#/ticket/${ticket._id}`);
  await expect(
    page.getByText('Cleared the paper jam and replaced the roller.', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: '4 out of 5' }).click();
  await page.getByLabel(/Anything to tell us/).fill('Fixed within the hour');
  await page.getByRole('button', { name: 'Yes, it is fixed – close ticket' }).click();
  await expect(page.getByText('Closed').first()).toBeVisible();
  const { data: closed } = await api('GET', `/tickets/${ticket._id}`, { token: employeeToken });
  expect(closed.status).toBe('CLOSED');
  expect(closed.feedback).toMatchObject({ rating: 4, comment: 'Fixed within the hour' });
});
