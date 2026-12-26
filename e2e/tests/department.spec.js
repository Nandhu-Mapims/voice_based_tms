// The department step of the intake form: the suggested department is chosen and highlighted;
// the employee keeps it or picks another (searchable list); with no suggestion the helpdesk
// decides unless one is picked. Also "Where?", which fills
// itself from the description but never replaces what the employee typed.
import { expect, test } from '@playwright/test';
import { apiLogin, description, myTickets, signIn } from '../support/helpers.js';

const departmentButton = (page) => page.getByRole('button', { name: 'Department', exact: true });

/** Opens the department list and picks the department whose name starts with `name`. */
async function pickDepartment(page, name) {
  await departmentButton(page).click();
  await page.getByRole('option', { name: new RegExp(`^${name}`) }).click();
}

test('the suggested department is chosen and highlighted; the employee may change it', async ({
  page,
}) => {
  await signIn(page, 'E2E-E3');
  await description(page).fill('The AC in the dialysis unit is not cooling since morning');
  const department = departmentButton(page);
  await expect(department).toContainText('Maintenance');
  await expect(department).toContainText('Suggested');
  await expect(department).toHaveClass(/is-suggested/);
  await pickDepartment(page, 'Biomedical engineering');
  await expect(department).not.toHaveClass(/is-suggested/);
  await page.getByRole('button', { name: 'Submit issue' }).click();
  await expect(page.locator('#receipt-title')).toContainText('Issue submitted');
  await expect(page.getByText(/Sent to/).locator('..')).toContainText('Biomedical engineering');

  const token = await apiLogin('E2E-E3');
  const ticket = (await myTickets(token)).find((t) => t.description.includes('dialysis'));
  expect(ticket.status).toBe('ASSIGNED');
});

test('the department list can be searched and used from the keyboard', async ({ page }) => {
  await signIn(page, 'E2E-E3');
  await description(page).fill('The printer is not printing, paper jam again on the second floor');
  await expect(departmentButton(page)).toContainText('IT');
  await departmentButton(page).click();
  await page.getByRole('combobox', { name: 'Search departments' }).fill('sterile');
  await expect(page.getByRole('option')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(departmentButton(page)).toContainText('CSSD');
  await page.getByRole('button', { name: 'Submit issue' }).click();
  await expect(page.locator('#receipt-title')).toContainText('Issue submitted');
  await expect(page.getByText(/Sent to/).locator('..')).toContainText('CSSD');
});

test('with no suggestion the ticket goes to the helpdesk unless one is chosen', async ({
  page,
}) => {
  await signIn(page, 'E2E-E3');
  await description(page).fill('Something strange keeps happening near the canteen entrance');
  await expect(page.getByText('We could not tell which department')).toBeVisible();
  await expect(departmentButton(page)).toHaveAttribute('data-value', '');
  await expect(departmentButton(page)).toContainText('Choose a department');
  await page.getByRole('button', { name: 'Submit issue' }).click();
  await expect(page.locator('#receipt-title')).toContainText('Issue submitted');
  await expect(page.getByText(/Sent to/).locator('..')).toContainText('Under review');
});

test('a department chosen before typing is kept when a suggestion arrives', async ({ page }) => {
  await signIn(page, 'E2E-E3');
  const department = departmentButton(page);
  await expect(department).toBeVisible();
  await pickDepartment(page, 'Biomedical engineering');
  await description(page).fill('The AC in the recovery ward is not cooling at all today');
  await expect(page.locator('.suggested-department')).toBeVisible();
  await expect(department).toContainText('Biomedical engineering');
  await expect(department).not.toHaveClass(/is-suggested/);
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
  await expect(departmentButton(page)).toContainText('IT');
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
  await expect(departmentButton(page)).toContainText('Electrical maintenance');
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
  await expect(departmentButton(page)).toContainText('IT');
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
