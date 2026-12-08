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
  await expect(panel).toContainText('Other limits: andesite belt funnel at 1, 1, 1: 150/min · belt at 1, 0, 1: 10,240/min');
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

test('selection shows the item rate without visiting Item flow', async ({ page }) => {
  await upload(page, fixture('flow_press_line.nbt'));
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
  // one travel-direction arrow per belt range (the press cuts the belt in two)
  await expect(page.locator('.viewer')).toHaveAttribute('data-arrows', '2');
});

// flow_press_line with the press driven by a water wheel without FlowScore (assumed full flow: 8 RPM ≈ 4.98/min).
const O = [100, 64, -200];
type P = [number, number, number];
const beltEast = (start: P, len: number): StructureSpec['blocks'] => Array.from({ length: len }, (_, k) => ({
  pos: [start[0] + k, start[1], start[2]] as P,
  id: 'create:belt',
  props: { horizontal_facing: 'east', slope: 'horizontal', part: k === 0 ? 'start' : k === len - 1 ? 'end' : 'middle', casing: 'false' },
  nbt: { Controller: [start[0] + O[0], start[1] + O[1], start[2] + O[2]], IsController: k === 0 ? 1 : 0, Length: len, Index: k },
}));
const funnel = (pos: P, facing: string) =>
  ({ pos, id: 'create:andesite_belt_funnel', props: { horizontal_facing: facing, shape: 'retracted', powered: 'false' } });
const wheelLine: StructureSpec = {
  size: [7, 3, 2],
  blocks: [
    ...beltEast([1, 0, 1], 5), { pos: [1, 0, 0], id: 'create:creative_motor', props: { facing: 'south' }, nbt: { ScrollValue: -64 } },
    { pos: [0, 1, 1], id: 'minecraft:chest', props: { facing: 'north', type: 'single' } }, funnel([1, 1, 1], 'east'),
    { pos: [3, 2, 1], id: 'create:mechanical_press', props: { horizontal_facing: 'north' } },
    { pos: [3, 2, 0], id: 'create:water_wheel', props: { facing: 'south' } },
    funnel([5, 1, 1], 'west'), { pos: [6, 1, 1], id: 'create:item_vault', props: { axis: 'x' } },
  ],
};

test('an assumption edit recomputes item flow', async ({ page }) => {
  const buffer = Buffer.from(await buildStructureNbt(wheelLine));
  await page.getByLabel('Choose schematic file').setInputFiles({ name: 'wheel_line.nbt', mimeType: 'application/octet-stream', buffer });
  const panel = await openFlow(page);
  await expect(panel.locator('.headline')).toContainText('At most ≈5 items/min — limited by mechanical press at 3, 2, 1');
  await page.getByRole('tab', { name: 'Assumptions' }).click();
  await page.getByLabel(/^Flow for create:water_wheel/).fill('0');
  await page.getByLabel(/^Flow for create:water_wheel/).blur();
  await page.getByRole('tab', { name: 'Item flow' }).click();
  await expect(panel.locator('.headline')).toContainText('At most 0 items/min');
  await expect(panel).not.toContainText("Couldn't analyse item flow");
});

// Two lines through a chest: chest A → andesite belt funnel → belt → chest X → brass belt funnel → belt → chest B.
const beltFunnel = (pos: P, facing: string, brass = false) =>
  ({ pos, id: brass ? 'create:brass_belt_funnel' : 'create:andesite_belt_funnel', props: { horizontal_facing: facing, shape: 'retracted', powered: 'false' } });
const chestAt = (pos: P) => ({ pos, id: 'minecraft:chest', props: { facing: 'north', type: 'single' } });
const motorAt = (pos: P, rpm: number) => ({ pos, id: 'create:creative_motor', props: { facing: 'south' }, nbt: { ScrollValue: rpm } });
const chain: StructureSpec = {
  size: [10, 3, 3],
  blocks: [
    ...beltEast([1, 0, 1], 3), motorAt([1, 0, 0], -64), chestAt([0, 1, 1]), beltFunnel([1, 1, 1], 'east'), beltFunnel([3, 1, 1], 'west'), chestAt([4, 1, 1]),
    beltFunnel([5, 1, 1], 'east', true), ...beltEast([5, 0, 1], 3), motorAt([5, 0, 0], -64), beltFunnel([7, 1, 1], 'west'), chestAt([8, 1, 1]),
  ],
};

test('clicking a line highlights its blocks in 3D; again clears, another line moves it', async ({ page }) => {
  const buffer = Buffer.from(await buildStructureNbt(chain));
  await page.getByLabel('Choose schematic file').setInputFiles({ name: 'chain.nbt', mimeType: 'application/octet-stream', buffer });
  const viewer = page.locator('.viewer[data-ready="true"]');
  await expect(viewer).toBeVisible({ timeout: 30_000 });
  const panel = await openFlow(page);
  const line1 = panel.getByRole('button', { name: 'Line 1', exact: true });
  const line2 = panel.getByRole('button', { name: 'Line 2', exact: true });
  await expect(viewer).toHaveAttribute('data-highlighted', '0');
  await line1.click();
  await expect(line1).toHaveAttribute('aria-pressed', 'true');
  // Line 1: chest A, funnel, 3 belt segments, funnel, chest X
  await expect(viewer).toHaveAttribute('data-highlighted', '7');
  await line2.click();
  await expect(line1).toHaveAttribute('aria-pressed', 'false');
  await expect(line2).toHaveAttribute('aria-pressed', 'true');
  // Line 2: chest X, brass funnel, 3 belt segments, funnel, chest B
  await expect(viewer).toHaveAttribute('data-highlighted', '7');
  await line2.click();
  await expect(line2).toHaveAttribute('aria-pressed', 'false');
  await expect(viewer).toHaveAttribute('data-highlighted', '0');
});
