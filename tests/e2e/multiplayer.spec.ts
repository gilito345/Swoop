import { expect, test, devices, type Browser } from '@playwright/test';
import { uiMove } from './helpers';

async function device(browser: Browser, d: keyof typeof devices) {
  const { defaultBrowserType: _ignored, ...opts } = devices[d] as typeof devices[keyof typeof devices] & { defaultBrowserType?: string };
  const ctx = await browser.newContext(opts);
  return ctx.newPage();
}

test('two separate devices: host, join by link, play in sync, refresh and rejoin', async ({ browser }) => {
  test.setTimeout(180_000);
  const host = await device(browser, 'iPhone 13');
  const guest = await device(browser, 'Pixel 7');

  await host.goto('/');
  await host.getByRole('button', { name: 'Host Multiplayer Game' }).click();
  await host.getByPlaceholder('Your name').fill('Hosty');
  await host.getByRole('button', { name: 'Create Room' }).click();
  const code = (await host.locator('.code-big').innerText()).trim();
  expect(code).toMatch(/^[A-Z0-9]{6}$/);
  await expect(host.locator('img.qr')).toBeVisible();

  // Guest opens the invite link
  await guest.goto(`/?room=${code}`);
  await guest.getByPlaceholder('Your name').fill('Guesty');
  await guest.getByRole('button', { name: 'Join Room' }).click();
  await expect(host.locator('.seat-list')).toContainText('Guesty');
  await guest.getByRole('button', { name: /tap Ready/ }).click();
  await expect(host.getByRole('button', { name: 'Start Game' })).toBeEnabled();
  await host.getByRole('button', { name: 'Start Game' }).click();

  for (const p of [host, guest]) await expect(p.locator('.hand .card')).toHaveCount(11);

  // Each device shows itself at the bottom and the other as an opponent.
  await expect(host.locator('.me-head')).toContainText('Hosty');
  await expect(guest.locator('.me-head')).toContainText('Guesty');
  await expect(host.locator('.opp')).toContainText(['Guesty']);

  // Play a few turns on both devices
  const until = Date.now() + 30_000;
  let moves = 0;
  while (Date.now() < until && moves < 6) {
    if (await uiMove(host)) moves++;
    if (await uiMove(guest)) moves++;
    await host.waitForTimeout(120);
  }
  expect(moves).toBeGreaterThan(0);
  // AI seats keep playing, so read both screens repeatedly until they agree (same authoritative state).
  await expect.poll(async () => {
    const [a, b] = await Promise.all([host.locator('.pile-meta').innerText(), guest.locator('.pile-meta').innerText()]);
    return a === b;
  }, { timeout: 15_000, intervals: [50, 100, 200] }).toBe(true);

  // Guest refreshes and is restored into the same seat with cards
  const before = await guest.locator('.me-head').innerText();
  await guest.reload();
  await expect(guest.locator('.me-head')).toContainText('Guesty');
  expect(before).toContain('Guesty');
  await expect(guest.locator('.hand .card, .my-table .card').first()).toBeVisible();

  // Chat reaction reaches the other device
  await guest.getByRole('button', { name: /^Chat/ }).click();
  await guest.getByRole('button', { name: 'Nice Swoop!' }).click();
  await expect(host.locator('.bubbles')).toContainText('Nice Swoop!');
});
