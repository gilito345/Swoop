import { expect, test } from '@playwright/test';

test('tutorial: offered on the first solo deal, every lesson completes, then a real game is dealt', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => { if (!localStorage.getItem('swoop.prefs')) localStorage.setItem('swoop.prefs', JSON.stringify({ animSpeed: 'off', sound: false })); });
  await page.goto('/');
  await page.getByRole('button', { name: 'Play Solo' }).click();
  await page.getByPlaceholder('Your name').fill('Tester');
  await page.getByRole('button', { name: 'Deal the cards' }).click();
  await expect(page.getByText('New to Swoop?')).toBeVisible();
  await page.getByRole('button', { name: 'Show me how to play' }).click();

  // Welcome is reading-only: moves are turned away.
  await page.getByRole('button', { name: 'Look at the table' }).click();
  await page.locator('.hand .card').first().click();
  await page.locator('.controls .btn.primary').first().click();
  await expect(page.locator('.coach')).toContainText('Just look around');
  await page.getByRole('button', { name: 'Next →' }).click();

  // A wrong move is explained and undone; a right one completes the lesson.
  await page.getByRole('button', { name: 'Got it, let me try' }).click();
  await page.locator('.hand .card', { hasText: 'K' }).first().click();
  await page.getByRole('button', { name: 'Collect Pile & Play' }).click();
  await page.locator('.modal').getByRole('button', { name: 'Collect & Play' }).click();
  await expect(page.locator('.coach')).toContainText('higher than the 9');
  await page.locator('.hand .card.tone-valid').first().click();
  await page.locator('.controls .btn.primary').first().click();
  await page.getByRole('button', { name: 'Next →' }).click();

  // The rest via "Show me".
  for (let lesson = 3; lesson <= 9; lesson++) {
    await page.getByRole('button', { name: 'Got it, let me try' }).click();
    while (await page.getByRole('button', { name: 'Show me' }).count()) {
      await page.getByRole('button', { name: 'Show me' }).click();
      await page.waitForTimeout(250);
    }
    if (lesson < 9) await page.getByRole('button', { name: 'Next →' }).click();
  }
  await page.getByRole('button', { name: 'See the scores →' }).click();
  await expect(page.getByText('Hand 1 complete')).toBeVisible();
  await page.getByRole('button', { name: 'Continue to Next Hand' }).click();
  await expect(page.getByText("You're ready to play!")).toBeVisible();
  await page.getByRole('button', { name: 'Deal the cards' }).click();
  await expect(page.locator('.hand .card')).toHaveCount(11);

  // Offered only once.
  await page.getByRole('button', { name: 'Pause' }).click();
  await page.getByRole('button', { name: 'New game' }).click();
  await page.getByRole('button', { name: 'Tap again to abandon this game' }).click();
  await expect(page.getByText('New to Swoop?')).toHaveCount(0);
  expect(errors).toEqual([]);
});
