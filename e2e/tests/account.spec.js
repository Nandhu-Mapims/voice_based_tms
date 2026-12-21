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

test('default password → own password → WhatsApp number → edit details and password', async ({
  page,
}) => {
  await start(page, 'E2E-NEW1', DEFAULT_PASSWORD);
  await expect(page.getByRole('heading', { name: 'Choose your own password' })).toBeVisible();
  await page.getByLabel('New password', { exact: true }).fill(PASSWORD);
  await page.getByLabel(/^(Confirm|Repeat|Type)/).fill(PASSWORD);
  await page.getByRole('button', { name: 'Save password' }).click();

  await expect(page.getByRole('heading', { name: 'Your WhatsApp number' })).toBeVisible();
  const number = page.getByLabel('WhatsApp number');
  await number.fill('12345');
  await page.getByRole('button', { name: 'Save number' }).click();
  await expect(page.getByRole('alert')).toContainText('10-digit');
  await number.fill('98765 01234');
  await page.getByRole('button', { name: 'Save number' }).click();
  await expect(page.locator('header .who')).toContainText('E2E-NEW1');

  await page.goto('/#/account');
  await expect(page.getByText('1234', { exact: false }).first()).toBeVisible();
  await page.getByLabel('Email').fill('new1@example.org');
  await page.getByLabel('Designation').fill('Staff nurse');
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Email')).toHaveValue('new1@example.org');
  await expect(page.getByLabel('Designation')).toHaveValue('Staff nurse');
  await expect(page.getByRole('button', { name: 'Change password' })).toBeVisible();
});

test('the number from the HR file is confirmed with one press; "Later" asks again next time', async ({
  page,
}) => {
  await start(page, 'E2E-NEW2', PASSWORD);
  await page.getByRole('button', { name: 'Later' }).click();
  await expect(page.locator('header .who')).toContainText('E2E-NEW2');
  await page.reload();
  await expect(page.locator('header .who')).toContainText('E2E-NEW2');

  await page.evaluate(() => sessionStorage.clear());
  await start(page, 'E2E-NEW2', PASSWORD);
  await expect(page.getByText('•3210')).toBeVisible();
  await page.getByRole('button', { name: 'This is my WhatsApp number' }).click();
  await expect(page.locator('header .who')).toContainText('E2E-NEW2');

  await page.evaluate(() => sessionStorage.clear());
  await signIn(page, 'E2E-NEW2');
});
