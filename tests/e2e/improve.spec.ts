import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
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

async function openImprove(page: Page) {
  await page.getByRole('tab', { name: 'Improve' }).click();
  const panel = page.getByRole('tabpanel');
  // the run has finished once the progress line is gone and either rows or the empty copy are shown
  await expect(panel.getByText(/Checking \d+ of \d+/)).toHaveCount(0, { timeout: 30_000 });
  return panel;
}

const rows = (page: Page, category: string) =>
  page.getByRole('tabpanel').getByRole('listitem').filter({ has: page.locator('.cat', { hasText: category }) });

test('lists and downloads', async ({ page }) => {
  await upload(page, fixture('brass_casings.nbt'));
  const panel = await openImprove(page);
  const row = rows(page, 'Cost').filter({ hasText: 'Swap 2 brass-encased shafts' });
  await expect(row).toHaveCount(1);
  const download = panel.getByRole('button', { name: 'Download improved .nbt' });
  await expect(download).toBeDisabled();
  await row.getByRole('checkbox').check();
  await expect(panel).toContainText('Selected: 1 change');
  await expect(panel).toContainText('OK');
  await expect(download).toBeEnabled();
  const [file] = await Promise.all([page.waitForEvent('download'), download.click()]);
  expect(file.suggestedFilename()).toBe('brass_casings-improved.nbt');
  const buffer = await readFile((await file.path())!);
  await page.getByLabel('Choose schematic file').setInputFiles({
    name: file.suggestedFilename(), mimeType: 'application/octet-stream', buffer,
  });
  await expect(page.locator('header .file')).toHaveText('brass_casings-improved.nbt');
  await page.getByRole('tab', { name: 'Materials' }).click();
  const mats = page.getByRole('tabpanel');
  await expect(mats).toContainText('andesite_encased_shaft');
  await expect(mats).not.toContainText('brass_encased_shaft');
});

test('speed suggestion with effect', async ({ page }) => {
  await upload(page, fixture('controller_headroom.nbt'));
  await openImprove(page);
  const speed = rows(page, 'Speed');
  await expect(speed).toHaveCount(1);
  await expect(speed.locator('.effect')).toContainText('→');
});

test('exclusive speed picks', async ({ page }) => {
  await upload(page, fixture('motor_and_controller.nbt'));
  await openImprove(page);
  const speed = rows(page, 'Speed');
  await expect(speed).toHaveCount(2);
  const first = speed.nth(0).getByRole('checkbox');
  const second = speed.nth(1).getByRole('checkbox');
  await first.check();
  await expect(first).toBeChecked();
  await second.check();
  await expect(second).toBeChecked();
  await expect(first).not.toBeChecked();
});

test('assumptions note', async ({ page }) => {
  await upload(page, fixture('overstressed_wheel.nbt'));
  await page.getByRole('tab', { name: 'Assumptions' }).click();
  await page.getByLabel(/^Flow for create:water_wheel/).fill('0');
  await page.getByLabel(/^Flow for create:water_wheel/).blur();
  const panel = await openImprove(page);
  await expect(panel.getByText(/Suggestions use your edited assumptions \(listed below\); the downloaded file doesn't store them — re-enter them after re-loading\./)).toBeVisible();
  await expect(panel.locator('.note')).toContainText('water_wheel');
});

test('nothing to suggest', async ({ page }) => {
  await upload(page, fixture('no_kinetics.nbt'));
  const panel = await openImprove(page);
  await expect(panel.getByText('No in-place improvements found for this build.')).toBeVisible();
  await expect(panel.getByText('Speed changes need a rotation speed controller or a creative motor in the network.')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Download improved .nbt', disabled: false })).toHaveCount(0);
});

test('unsafe rejected listed', async ({ page }) => {
  await upload(page, fixture('gearbox_to_belt.nbt'));
  const panel = await openImprove(page);
  const summary = panel.getByText(/1 candidate changes? (were|was) rejected as unsafe/);
  await expect(summary).toBeVisible();
  await summary.click();
  await expect(panel).toContainText('Replace gearbox at 0, 0, 2 with an andesite-encased shaft — reverses create:belt');
});
