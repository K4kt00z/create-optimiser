import { test, expect, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (n: string) => join(here, '..', 'fixtures', n);

let errors: string[];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
});
test.afterEach(() => {
  expect(errors).toEqual([]);
});

const upload = (page: Page, file: string) =>
  page.getByLabel('Choose schematic file').setInputFiles(file);

async function openFlow(page: Page) {
  await page.getByRole('tab', { name: 'Item flow' }).click();
  return page.getByRole('tabpanel');
}

test('press line: line header and limiting press', async ({ page }) => {
  await upload(page, fixture('flow_press_line.nbt'));
  const panel = await openFlow(page);
  await expect(panel).toContainText('Line 1');
  await expect(panel).toContainText('limited by mechanical press at');
  await expect(panel).toContainText('At most ≈38.7 items/min');
  await expect(panel.locator('.badge.assumed')).toHaveCount(1);
  await expect(panel).toContainText('Other limits:');
});

test('tunnel split: group of presses', async ({ page }) => {
  await upload(page, fixture('flow_tunnel_split.nbt'));
  const panel = await openFlow(page);
  await expect(panel).toContainText('limited by 2 mechanical presses');
  await expect(panel).toContainText('together at most ≈77.4/min');
});

test('unsupported end: not followed', async ({ page }) => {
  await upload(page, fixture('flow_unsupported_end.nbt'));
  const panel = await openFlow(page);
  await expect(panel).toContainText('(not followed)');
  await expect(panel).toContainText('continues into weighted ejector at 4, 0, 1');
});

test('no item lines', async ({ page }) => {
  await upload(page, fixture('no_kinetics.nbt'));
  const panel = await openFlow(page);
  await expect(panel).toContainText('No item lines found in this build.');
});

test('selection shows the item rate', async ({ page }) => {
  await upload(page, fixture('flow_press_line.nbt'));
  await openFlow(page);
  await page.getByRole('tab', { name: 'Machines' }).click();
  await page.getByRole('row').filter({ hasText: 'mechanical_press' }).click();
  const sel = page.getByRole('region', { name: 'Selected block' });
  await expect(sel).toContainText('Items: at most ≈38.7/min (Line 1)');
});

test('3D mode by item flow', async ({ page }) => {
  await upload(page, fixture('flow_press_line.nbt'));
  await expect(page.locator('.viewer[data-ready="true"]')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'By item flow' }).click();
  await expect(page.locator('.viewer[data-mode="flow"]')).toBeVisible();
  await expect(page.getByLabel('Item flow colours')).toContainText('Line 1');
});
