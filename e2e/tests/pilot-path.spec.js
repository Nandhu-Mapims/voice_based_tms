// The pilot's main path end to end (plan Phase 10): an employee reports a printer fault on a
// phone, it reaches the IT department at once, where all its staff see it; one of them picks it
// up and resolves it on a desktop, and the employee rates and confirms the fix, which closes it.
import { devices, expect, test } from '@playwright/test';
import { api, apiLogin, description, myTickets, signIn } from '../support/helpers.js';

test('employee → IT staff → picked up → resolved → confirmed and closed', async ({
  page,
  browser,
}) => {
  await signIn(page, 'E2E-E2');
  await description(page).fill('The printer in ward 3 is not printing, paper jam light is on');
  // The form suggests the department and the employee keeps it.
  const department = page.getByRole('button', { name: 'Department', exact: true });
  await expect(department).toContainText('IT');
  await expect(department).toContainText('Suggested');
  await page.getByRole('button', { name: 'Submit issue' }).click();
  await expect(page.locator('#receipt-title')).toContainText('Issue submitted');
  await expect(page.getByText(/Sent to/).locator('..')).toContainText('IT');

  const employeeToken = await apiLogin('E2E-E2');
  const ticket = (await myTickets(employeeToken)).find((t) => t.description.includes('paper jam'));
  expect(ticket.status).toBe('ASSIGNED');

  // Every member of IT's staff sees it waiting to be picked up.
  const desk = await browser.newContext({ ...devices['Desktop Chrome'] });
  const colleague = await desk.newPage();
  await signIn(colleague, 'E2E-IT2');
  await colleague.getByRole('link', { name: 'Work queue' }).first().click();
  await expect(colleague.getByRole('button', { name: /Not picked/, pressed: true })).toBeVisible();
  await expect(colleague.getByText(ticket.number)).toBeVisible();

  const tech = await desk.newPage();
  await signIn(tech, 'E2E-IT1');
  await tech.goto('/#/queue');
  await tech.getByText(ticket.number).click();
  await tech.getByRole('button', { name: 'Start work' }).click();
  await expect(tech.locator('dt:has-text("Picked up by") + dd')).toHaveText('IT Engineer 1');
  await tech.getByRole('button', { name: 'Resolve, with a summary' }).click();
  await tech
    .getByRole('textbox', { name: 'Resolve, with a summary' })
    .fill('Cleared the paper jam and replaced the roller.');
  await tech.getByRole('button', { name: 'Mark resolved' }).click();
  await expect(tech.getByText('Resolved – awaiting confirmation').first()).toBeVisible();

  // Once picked up, the others can read it but not take it.
  await colleague.goto(`/#/ticket/${ticket._id}`);
  await expect(colleague.locator('dt:has-text("Picked up by") + dd')).toHaveText('IT Engineer 1');
  await expect(colleague.getByRole('button', { name: 'Start work' })).toHaveCount(0);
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
