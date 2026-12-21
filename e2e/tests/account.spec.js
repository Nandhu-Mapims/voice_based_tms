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

test('first sign-in: check the details and set a password on one screen, edit later', async ({
  page,
}) => {
  await start(page, 'E2E-NEW1', DEFAULT_PASSWORD);
  await expect(page.getByRole('heading', { name: 'Welcome, New Joiner' })).toBeVisible();
  await expect(page.getByLabel('Designation')).toHaveValue('Technician');
  await expect(page.getByLabel('WhatsApp number')).toHaveValue('+91 ••••• •1111');
  await page.getByRole('button', { name: 'Change', exact: true }).click();
  await page.getByLabel('WhatsApp number').fill('12345');
  await page.getByLabel('Designation').fill('Staff nurse');

  const password = page.getByLabel('New password', { exact: true });
  await password.fill('six666');
  await page.getByRole('button', { name: 'Show password' }).first().click();
  await expect(password).toHaveAttribute('type', 'text');
  const save = page.getByRole('button', { name: 'Save and continue' });
  await page.getByLabel('Type the new password again').fill('six667');
  await save.click();
  await expect(page.getByRole('alert')).toContainText('Both passwords match');
  await page.getByLabel('Type the new password again').fill('six666');
  await save.click();
  await expect(page.getByRole('alert')).toContainText('10-digit');
  await page.getByLabel('WhatsApp number').fill('98765 01234');
  await save.click();
  await expect(page.locator('header .who')).toContainText('E2E-NEW1');
  await expect(popup(page)).toBeHidden();

  await page.goto('/#/account');
  await expect(page.getByLabel('WhatsApp number')).toHaveValue('+91 ••••• •1234');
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
  await expect(popup(page).getByLabel('WhatsApp number')).toHaveValue('+91 ••••• •3210');
  await popup(page).getByLabel('Designation').fill('Nurse');
  await popup(page).getByRole('button', { name: 'Save details' }).click();
  await expect(popup(page)).toBeHidden();

  await page.evaluate(() => sessionStorage.clear());
  await signIn(page, 'E2E-NEW2');
  await expect(popup(page)).toBeHidden();
});
