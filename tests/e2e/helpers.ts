import type { Page } from '@playwright/test';

/** Make one legal move through the UI if it is our turn. Returns true if it acted. */
export async function uiMove(page: Page): Promise<boolean> {
  const status = await page.locator('.me-head .status').innerText().catch(() => '');
  if (!/Your turn|Add more/.test(status)) return false;
  if (/Add more/.test(status)) {
    await page.getByRole('button', { name: 'End Turn' }).click();
    return true;
  }
  const pick = async (sel: string) => {
    const el = page.locator(sel).first();
    if (await el.count()) { await el.click({ position: { x: 8, y: 24 } }); return true; }
    return false;
  };
  if (await pick('.hand .card.tone-valid, .my-table .over.tone-valid')) {
    await page.locator('.controls .btn.primary').first().click();
    return true;
  }
  if (await pick('.my-table .mystery-available')) {
    await page.getByRole('button', { name: 'Reveal Mystery Card' }).click();
    return true;
  }
  if (await pick('.hand .card.tone-swoop, .my-table .over.tone-swoop')) {
    await page.locator('.controls .btn.gold').click();
    return true;
  }
  if (await pick('.hand .card.tone-collect, .my-table .over.tone-collect')) {
    await page.getByRole('button', { name: 'Collect Pile & Play' }).click();
    await page.locator('.modal').getByRole('button', { name: 'Collect & Play' }).click();
    return true;
  }
  return false;
}
