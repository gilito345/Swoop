import { expect, test } from '@playwright/test';
import { uiMove } from './helpers';

test('solo: play a full hand through the UI, see the scoring summary, pause and resume', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // tutorialOffered: this test is about solo play; the tutorial has its own test.
  await page.addInitScript(() => localStorage.setItem('swoop.prefs', JSON.stringify({ animSpeed: 'off', sound: false, tutorialOffered: true })));
  await page.goto('/');
  await page.getByRole('button', { name: 'Play Solo' }).click();
  await page.getByPlaceholder('Your name').fill('Tester');
  await page.getByRole('button', { name: 'Deal the cards' }).click();
  await expect(page.locator('.hand .card')).toHaveCount(11);
  await expect(page.locator('.my-table .slot')).toHaveCount(4);

  // Pause / save / resume
  await page.getByRole('button', { name: 'Pause' }).click();
  await page.getByRole('button', { name: 'Save & exit to menu' }).click();
  await page.getByRole('button', { name: 'Resume Game' }).click();
  await expect(page.locator('.hand .card').first()).toBeVisible();

  const deadline = Date.now() + 100_000;
  while (Date.now() < deadline) {
    if (await page.getByText(/complete$/).count()) break;
    if (!(await uiMove(page))) await page.waitForTimeout(150);
    else await page.waitForTimeout(80);
  }
  await expect(page.getByRole('dialog')).toContainText('complete');
  await expect(page.locator('.summary-row')).toHaveCount(4);
  await page.getByRole('button', { name: 'Continue to Next Hand' }).click();
  await expect(page.locator('.tb-title')).toContainText('Hand 2');
  expect(errors).toEqual([]);
});
