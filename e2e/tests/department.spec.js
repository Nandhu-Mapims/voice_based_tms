// The department step of the intake form: the employee keeps the suggested department, picks
// another one, or leaves it to the helpdesk when nothing matched. Also "Where?", which fills
// itself from the description but never replaces what the employee typed.
import { expect, test } from '@playwright/test';
import { apiLogin, description, myTickets, signIn } from '../support/helpers.js';

test('the employee changes the suggested department before submitting', async ({ page }) => {
  await signIn(page, 'E2E-E3');
  await description(page).fill('The AC in the dialysis unit is not cooling since morning');
  await expect(page.locator('.suggested-department')).toContainText('Maintenance');
  await page.getByText('No, choose another').click();
  await page
    .getByRole('combobox', { name: 'Department', exact: true })
    .selectOption({ label: 'Biomedical engineering – Medical equipment' });
  await page.getByRole('button', { name: 'Submit issue' }).click();
  await expect(page.locator('#receipt-title')).toContainText('Issue submitted');
  await expect(page.getByText(/Sent to/).locator('..')).toContainText('Biomedical engineering');

  const token = await apiLogin('E2E-E3');
  const ticket = (await myTickets(token)).find((t) => t.description.includes('dialysis'));
  expect(ticket.status).toBe('ASSIGNED');
});

test('"No, choose another" needs a department before the ticket is sent', async ({ page }) => {
  await signIn(page, 'E2E-E3');
  await description(page).fill('The printer is not printing, paper jam again on the second floor');
  await expect(page.locator('.suggested-department')).toContainText('IT');
  await page.getByText('No, choose another').click();
  await page.getByRole('button', { name: 'Submit issue' }).click();
  await expect(page.getByRole('alert')).toContainText('Choose a department');
  await expect(page.locator('#receipt-title')).toHaveCount(0);
  await page.locator('.department-step').getByText('Not sure', { exact: true }).click();
  await page.getByRole('button', { name: 'Submit issue' }).click();
  await expect(page.locator('#receipt-title')).toContainText('Issue submitted');
});

test('with no suggestion the ticket goes to the helpdesk unless one is chosen', async ({
  page,
}) => {
  await signIn(page, 'E2E-E3');
  await description(page).fill('Something strange keeps happening near the canteen entrance');
  await expect(page.getByText('We could not tell which department')).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Department', exact: true })).toHaveValue('');
  await page.getByRole('button', { name: 'Submit issue' }).click();
  await expect(page.locator('#receipt-title')).toContainText('Issue submitted');
  await expect(page.getByText(/Sent to/).locator('..')).toContainText('Under review');
});

test('a department chosen before typing is kept when a suggestion arrives', async ({ page }) => {
  await signIn(page, 'E2E-E3');
  const department = page.getByRole('combobox', { name: 'Department', exact: true });
  await expect(department).toBeVisible();
  await department.selectOption({ label: 'Biomedical engineering – Medical equipment' });
  await description(page).fill('The AC in the recovery ward is not cooling at all today');
  await expect(page.locator('.suggested-department')).toContainText('Maintenance');
  await expect(page.getByLabel('No, choose another')).toBeChecked();
  await expect(department).toHaveValue(/.+/);
  await page.getByRole('button', { name: 'Submit issue' }).click();
  await expect(page.locator('#receipt-title')).toContainText('Issue submitted');
  await expect(page.getByText(/Sent to/).locator('..')).toContainText('Biomedical engineering');
});

test('"Where?" follows the description, but a place the employee typed is kept', async ({
  page,
}) => {
  await signIn(page, 'E2E-E3');
  const where = page.getByLabel(/Where/);
  await description(page).fill('The computer in the ICU is not starting since morning');
  await expect(where).toHaveValue('ICU');
  await description(page).fill('The computer in ward 7 is not starting since morning');
  await expect(where).toHaveValue('Ward 7');
  await where.fill('Main lobby');
  await description(page).fill('The computer in bed 4 area is not starting since morning');
  await expect(page.locator('.suggested-department')).toContainText('IT');
  await expect(where).toHaveValue('Main lobby');
});

test('a report that sounds like an emergency says to call first, and can still be sent', async ({
  page,
}) => {
  await signIn(page, 'E2E-E3');
  await description(page).fill('Smoke is coming from the switch board near the nurses station');
  const notice = page.locator('.emergency-notice');
  await expect(notice).toContainText('Call first');
  await expect(notice).toContainText('A ticket does not bring help by itself');
  await expect(page.locator('.suggested-department')).toContainText('Electrical maintenance');
  await page.getByRole('button', { name: 'Submit issue' }).click();
  await expect(page.locator('#receipt-title')).toContainText('Issue submitted');
});

test('a report with problems for two departments is sent as two linked tickets', async ({
  page,
}) => {
  await signIn(page, 'E2E-E3');
  await description(page).fill(
    'The printer in the billing office is not printing and the toilet there is not cleaned',
  );
  await expect(page.locator('.suggested-department')).toContainText('IT');
  const extra = page.locator('.also-departments label.chip', { hasText: 'Housekeeping' });
  await expect(extra.locator('input')).toBeChecked();
  await expect(page.getByText('sent as 2 linked tickets')).toBeVisible();
  await page.getByRole('button', { name: 'Submit issue' }).click();
  await expect(page.locator('#receipt-title')).toContainText('Issue submitted');
  await expect(page.getByText('Also sent to').locator('..')).toContainText('Housekeeping');

  const token = await apiLogin('E2E-E3');
  const tickets = (await myTickets(token)).filter((t) => t.description.includes('billing office'));
  expect(tickets.map((t) => t.department?.name).sort()).toEqual(['Housekeeping', 'IT']);
});
