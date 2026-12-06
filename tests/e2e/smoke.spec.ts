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

test('loads fixture and shows network', async ({ page }) => {
  await upload(page, fixture('motor_press.nbt'));
  const overview = page.getByRole('tabpanel');
  await expect(overview).toContainText('512');
  await expect(overview).toContainText('1,048,576');
  await expect(page.locator('.viewer[data-ready="true"]')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('tab', { name: 'Machines' }).click();
  const press = page.getByRole('row').filter({ hasText: 'mechanical_press' });
  await expect(press).toContainText('≈38.7');
});

test('shows bottleneck', async ({ page }) => {
  await upload(page, fixture('gearbox_belt.nbt'));
  await page.getByRole('tab', { name: 'Machines' }).click();
  await expect(page.getByLabel('Bottleneck')).toHaveCount(1);
});

test('rejects png', async ({ page }) => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  );
  await page.getByLabel('Choose schematic file').setInputFiles({ name: 'x.png', mimeType: 'image/png', buffer: png });
  await expect(page.getByText("This doesn't look like a Create schematic.")).toBeVisible();
});

test('assumption edit recomputes', async ({ page }) => {
  await upload(page, fixture('overstressed_wheel.nbt'));
  const overview = page.getByRole('tabpanel');
  await expect(overview.getByText('Overstressed')).toBeVisible();
  await page.getByRole('tab', { name: 'Assumptions' }).click();
  await page.getByLabel(/^Flow for create:water_wheel/).fill('0');
  await page.getByLabel(/^Flow for create:water_wheel/).blur();
  await page.getByRole('tab', { name: 'Overview' }).click();
  await expect(overview.getByText('Overstressed')).toHaveCount(0);
  await expect(overview).toContainText(/\b0 SU/);
});
