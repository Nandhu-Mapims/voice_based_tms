// Every screen on every size of device: nothing is wider than the screen, the bars stay on it,
// fields are large enough that an iPhone does not zoom in, buttons and fields are big enough to
// tap, and the end of the page is not hidden behind the bottom bar. Light theme unless chosen.
import { expect, test } from '@playwright/test';
import { api, apiLogin, signIn } from '../support/helpers.js';

const SIZES = [
  { name: 'small phone', width: 320, height: 568 },
  { name: 'Android phone', width: 360, height: 780 },
  { name: 'phone', width: 390, height: 844 },
  { name: 'phone held sideways', width: 844, height: 390 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'tablet held sideways', width: 1024, height: 768 },
  { name: 'laptop', width: 1366, height: 768 },
  { name: 'large screen', width: 1920, height: 1080 },
];
// Smallest height of a button or field on a touch screen (the style aims at 44px).
const MIN_TAP = 40;
const EMPLOYEE_PAGES = ['new', 'mine', 'alerts', 'account'];
const ADMIN_PAGES = [
  ...['queue', 'reports', 'employees', 'import', 'departments', 'categories', 'sla'],
  ...['routing', 'voice', 'notifications', 'exceptions', 'audit', 'settings'],
];
// Codes and serial numbers without a space are what widens a page.
const LONG_WORD = `Printer error ${'PRN0'.repeat(30)} in ward 3`;

/** What sticks out of the screen, and fields whose text is under 16px on a touch screen. */
const problems = (page) =>
  page.evaluate((minTap) => {
    const width = document.documentElement.clientWidth;
    const found = [];
    if (document.documentElement.scrollWidth > width + 1)
      found.push(`page is ${document.documentElement.scrollWidth}px wide on ${width}px`);
    for (const bar of document.querySelectorAll('.topbar, .bottombar')) {
      const box = bar.getBoundingClientRect();
      if (box.width && (box.left < -1 || box.right > width + 1)) found.push(bar.className);
    }
    if (width <= 900) {
      for (const field of document.querySelectorAll('input, select, textarea'))
        if (!/checkbox|radio/.test(field.type) && parseFloat(getComputedStyle(field).fontSize) < 16)
          found.push(`small text in ${field.outerHTML.slice(0, 80)}`);
      const tappable = document.querySelectorAll(
        'main button, main select, main input:not([type=checkbox]):not([type=radio]):not([type=file]), main a.button, .bottombar a, .bottombar button',
      );
      for (const item of tappable) {
        const box = item.getBoundingClientRect();
        if (box.width && box.height && box.height < minTap && !item.closest('.sr-only'))
          found.push(`${Math.round(box.height)}px to tap: ${item.outerHTML.slice(0, 90)}`);
      }
      // At the end of the page the last thing on it is above the bottom bar.
      const bar = document.querySelector('.bottombar');
      if (bar && getComputedStyle(bar).display !== 'none') {
        // Instantly: the page may scroll smoothly, which would measure before it arrives.
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
        const items = [...document.querySelectorAll('main *')].filter((el) => {
          const box = el.getBoundingClientRect();
          // Not what is folded away (a closed "Show as a table" still has a size).
          return (
            box.height > 0 &&
            el.children.length === 0 &&
            el.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true })
          );
        });
        const bottom = (el) => el.getBoundingClientRect().bottom;
        const lowest = items.reduce((low, el) => (bottom(el) > bottom(low) ? el : low), items[0]);
        const under = lowest ? bottom(lowest) - bar.getBoundingClientRect().top : 0;
        if (under > 1)
          found.push(
            `${Math.round(under)}px under the bottom bar: ${lowest.outerHTML.slice(0, 90)}`,
          );
        window.scrollTo({ top: 0, behavior: 'instant' });
      }
    }
    return found;
  }, MIN_TAP);

async function checkPages(page, token, paths) {
  await page.addInitScript((value) => sessionStorage.setItem('ticket_token', value), token);
  for (const path of paths) {
    await page.goto(`/#/${path}`);
    await expect(page.locator('main h2, main h1').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(await problems(page), path).toEqual([]);
  }
}

test.describe('responsive', () => {
  let employee;
  let staff;
  let admin;
  let ticketId;
  test.beforeAll(async () => {
    [employee, staff, admin] = await Promise.all(
      ['E2E-E5', 'E2E-IT2', 'E2E-ADMIN'].map((id) => apiLogin(id)),
    );
    const { data } = await api('POST', '/tickets', {
      token: employee,
      body: { description: LONG_WORD, clientRequestId: crypto.randomUUID() },
    });
    ticketId = data._id;
  });

  for (const { name, width, height } of SIZES) {
    test(`fits a ${name}: employee screens`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await checkPages(page, employee, [...EMPLOYEE_PAGES, `ticket/${ticketId}`]);
    });
    test(`fits a ${name}: staff ticket`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await checkPages(page, staff, ['queue', `ticket/${ticketId}`]);
    });
    test(`fits a ${name}: admin screens`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await checkPages(page, admin, ADMIN_PAGES);
    });
  }

  test('an employee opened from a long list appears on screen', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await checkPages(page, admin, ['employees']);
    await page.locator('main table button').last().click();
    await expect(page.getByRole('button', { name: 'Save changes' })).toBeVisible();
    await expect(page.locator('.reveal h3').first()).toBeInViewport();
    await page.getByRole('button', { name: 'Close and go back to the list' }).click();
    await expect(page.locator('.reveal')).toHaveCount(0);
  });

  test('light on a phone set to dark, until dark is chosen in the menu', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await signIn(page, 'E2E-E5');
    const theme = page.locator('html');
    await expect(theme).toHaveAttribute('data-theme', 'light');
    await page.getByRole('button', { name: 'Menu' }).click();
    await page.getByRole('button', { name: 'Switch to dark mode' }).click();
    await expect(theme).toHaveAttribute('data-theme', 'dark');
    await page.reload();
    await expect(theme).toHaveAttribute('data-theme', 'dark');
    await page.getByRole('button', { name: 'Menu' }).click();
    await page.getByRole('button', { name: 'Switch to light mode' }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('.app.menu-open')).toHaveCount(0);
    await expect(theme).toHaveAttribute('data-theme', 'light');
  });
});
