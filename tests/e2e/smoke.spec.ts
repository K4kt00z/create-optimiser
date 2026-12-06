import { test, expect, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { buildStructureNbt, type StructureSpec } from '../helpers/structure';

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

test('overstressed network: machines stopped, no OK badge, assumed badges', async ({ page }) => {
  await upload(page, fixture('overstressed_wheel.nbt'));
  const panel = page.getByRole('tabpanel');
  await expect(panel.locator('h3')).toContainText('Overstressed');
  await expect(panel.locator('h3 .badge', { hasText: /^OK$/ })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Machines' }).click();
  const rows = page.getByRole('row').filter({ hasText: 'mechanical_press' });
  await expect(rows).toHaveCount(5);
  await expect(rows.first()).toContainText('stopped (overstressed)');
  await expect(rows.first()).toContainText('assumed');
  await expect(page.getByLabel('Bottleneck')).toHaveCount(0);
});

test('machine without power shows 0 (no power)', async ({ page }) => {
  const buffer = Buffer.from(await buildStructureNbt({
    size: [2, 1, 1],
    blocks: [
      { pos: [0, 0, 0], id: 'create:shaft', props: { axis: 'x' } },
      { pos: [1, 0, 0], id: 'create:mechanical_press', props: { horizontal_facing: 'east' } },
    ],
  }));
  await page.getByLabel('Choose schematic file').setInputFiles({ name: 'idle.nbt', mimeType: 'application/octet-stream', buffer });
  await page.getByRole('tab', { name: 'Machines' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'mechanical_press' })).toContainText('0 (no power)');
});

test('selecting a machine row shows the selection panel', async ({ page }) => {
  await upload(page, fixture('motor_press.nbt'));
  await page.getByRole('tab', { name: 'Machines' }).click();
  await page.getByRole('row').filter({ hasText: 'mechanical_press' }).click();
  const sel = page.getByRole('region', { name: 'Selected block' });
  await expect(sel).toContainText('create:mechanical_press');
  await expect(sel).toContainText('2, 0, 0');
  await expect(sel).toContainText('OK');
  await expect(sel).toContainText('64');
  await expect(sel).toContainText('512 SU');
  await page.getByRole('button', { name: 'Clear selection' }).click();
  await expect(sel).toHaveCount(0);
});

test('clicking a block in the 3D view selects it', async ({ page }) => {
  await upload(page, fixture('motor_press.nbt'));
  const viewer = page.locator('.viewer[data-ready="true"]');
  await expect(viewer).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'By status' }).click();
  const box = (await page.locator('.viewer canvas').boundingBox())!;
  // the camera is fitted to the 3×1×1 build, so the centre of the canvas is on the shaft
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const sel = page.getByRole('region', { name: 'Selected block' });
  await expect(sel).toContainText('shaft');
  await expect(sel).toContainText('RPM');
  await expect(sel).toContainText('OK');
});

test('in status mode clicks pass through non-kinetic blocks', async ({ page }) => {
  // stone wraps the motor → shaft → press line on the camera side (+y, +z)
  const stone = (x: number, y: number, z: number) => ({ pos: [x, y, z] as [number, number, number], id: 'minecraft:stone' });
  const blocks: StructureSpec['blocks'] = [
    { pos: [0, 0, 0] as [number, number, number], id: 'create:creative_motor', props: { facing: 'east' }, nbt: { ScrollValue: 64 } },
    { pos: [1, 0, 0] as [number, number, number], id: 'create:shaft', props: { axis: 'x' } },
    { pos: [2, 0, 0] as [number, number, number], id: 'create:mechanical_press', props: { horizontal_facing: 'east' } },
  ];
  for (let x = 0; x < 3; x++) blocks.push(stone(x, 0, 1), stone(x, 1, 0), stone(x, 1, 1));
  const buffer = Buffer.from(await buildStructureNbt({ size: [3, 2, 2], blocks }));
  await page.getByLabel('Choose schematic file').setInputFiles({ name: 'wrapped.nbt', mimeType: 'application/octet-stream', buffer });
  await expect(page.locator('.viewer[data-ready="true"]')).toBeVisible({ timeout: 30_000 });
  const box = (await page.locator('.viewer canvas').boundingBox())!;
  const centre = () => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const sel = page.getByRole('region', { name: 'Selected block' });
  await centre();
  await expect(sel).toContainText('stone');
  await expect(sel).toContainText('Not a kinetic block');
  await page.getByRole('button', { name: 'By status' }).click();
  await centre();
  await expect(sel).toContainText('create:shaft');
  await expect(sel).toContainText('1, 0, 0');
});

test('water wheel flow is a whole number', async ({ page }) => {
  await upload(page, fixture('overstressed_wheel.nbt'));
  await page.getByRole('tab', { name: 'Assumptions' }).click();
  const flow = page.getByLabel(/^Flow for create:water_wheel/);
  await expect(flow).toHaveAttribute('step', '1');
  await flow.fill('0.4');
  await flow.blur();
  await expect(flow).toHaveValue('0');
});

test('machine on a conflicting network shows would break', async ({ page }) => {
  const buffer = Buffer.from(await buildStructureNbt({
    size: [3, 1, 1],
    blocks: [
      { pos: [0, 0, 0], id: 'create:creative_motor', props: { facing: 'east' }, nbt: { ScrollValue: 64 } },
      { pos: [1, 0, 0], id: 'create:mechanical_press', props: { horizontal_facing: 'east' } },
      { pos: [2, 0, 0], id: 'create:creative_motor', props: { facing: 'west' }, nbt: { ScrollValue: 64 } },
    ],
  }));
  await page.getByLabel('Choose schematic file').setInputFiles({ name: 'conflict.nbt', mimeType: 'application/octet-stream', buffer });
  await expect(page.getByRole('tabpanel').locator('h3')).toContainText('Conflict');
  await page.getByRole('tab', { name: 'Machines' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'mechanical_press' })).toContainText('would break (conflict)');
});
