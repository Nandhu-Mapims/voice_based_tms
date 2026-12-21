// The first sign-in of an imported employee, and the details they keep up to date themselves.
import { expect, test } from '@playwright/test';
import { DEFAULT_PASSWORD, PASSWORD } from '../support/env.js';
import { signIn } from '../support/helpers.js';

const start = async (page, employeeId, password) => {
  await page.goto('/');
  await page.getByLabel('Employee ID').fill(employeeId);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
};

const popup = (page) => page.getByRole('dialog', { name: 'Complete your details' });

test('default password → own password → details popup → edit details later', async ({ page }) => {
  await start(page, 'E2E-NEW1', DEFAULT_PASSWORD);
  await expect(page.getByRole('heading', { name: 'Choose your own password' })).toBeVisible();
  const password = page.getByLabel('New password', { exact: true });
  await password.fill('six666');
  await page.getByRole('button', { name: 'Show password' }).first().click();
  await expect(password).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Hide password' }).click();
  await expect(password).toHaveAttribute('type', 'password');
  await page.getByLabel('Type the new password again').fill('six666');
  await page.getByRole('button', { name: 'Save password' }).click();

  const number = popup(page).getByLabel('WhatsApp number');
  await popup(page).getByLabel('Designation').fill('Staff nurse');
  await number.fill('12345');
  await popup(page).getByRole('button', { name: 'Save details' }).click();
  await expect(popup(page).getByRole('alert')).toContainText('10-digit');
  await number.fill('98765 01234');
  await popup(page).getByRole('button', { name: 'Save details' }).click();
  await expect(popup(page)).toBeHidden();
  await expect(page.locator('header .who')).toContainText('E2E-NEW1');

  await page.goto('/#/account');
  await expect(page.getByText('Now: +91 ••••• •1234')).toBeVisible();
  await page.getByLabel('Email').fill('new1@example.org');
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Email')).toHaveValue('new1@example.org');
  await expect(page.getByLabel('Designation')).toHaveValue('Staff nurse');
});

test('"Later" asks again next time; the number from the HR file only needs confirming', async ({
  page,
}) => {
  await start(page, 'E2E-NEW2', PASSWORD);
  await popup(page).getByRole('button', { name: 'Later' }).click();
  await expect(popup(page)).toBeHidden();
  await page.reload();
  await expect(page.locator('header .who')).toContainText('E2E-NEW2');
  await expect(popup(page)).toBeHidden();

  await page.evaluate(() => sessionStorage.clear());
  await start(page, 'E2E-NEW2', PASSWORD);
  await expect(popup(page).getByText('•3210')).toBeVisible();
  await popup(page).getByLabel('Designation').fill('Nurse');
  await popup(page).getByRole('button', { name: 'Save details' }).click();
  await expect(popup(page)).toBeHidden();

  await page.evaluate(() => sessionStorage.clear());
  await signIn(page, 'E2E-NEW2');
  await expect(popup(page)).toBeHidden();
});
