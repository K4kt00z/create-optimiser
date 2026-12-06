import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import textures from '../../src/data/textures.json';
import blocks from '../../src/data/blocks.json';

const PUB = join(__dirname, '../../public/textures');
type Entry = { top?: string; side?: string; bottom?: string; color: string };
const table = textures as Record<string, Entry>;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe('bundled textures', () => {
  it('every referenced texture file exists under public/textures', () => {
    for (const [id, e] of Object.entries(table)) {
      for (const face of ['top', 'side', 'bottom'] as const) {
        const p = e[face];
        if (p === undefined) continue;
        expect(p, `${id}.${face}`).toMatch(/^(woc|bw)\/.+\.png$/);
        expect(existsSync(join(PUB, p)), `${id}.${face} -> ${p}`).toBe(true);
      }
    }
  });

  it('has a hex colour for every block in blocks.json and common vanilla blocks', () => {
    const ids = [
      ...(blocks as { id: string }[]).map((b) => b.id),
      'minecraft:stone', 'minecraft:cobblestone', 'minecraft:oak_planks', 'minecraft:glass',
      'minecraft:water', 'minecraft:grass_block', 'create:andesite_casing', 'create:basin',
    ];
    for (const id of ids) {
      expect(table[id], id).toBeDefined();
      expect(table[id].color, id).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('bundles MIT licences with credit', () => {
    const woc = readFileSync(join(PUB, 'woc/LICENSE.woc.txt'), 'utf8');
    const bw = readFileSync(join(PUB, 'bw/LICENSE.bw.txt'), 'utf8');
    expect(woc.startsWith('MIT License')).toBe(true);
    expect(woc).toContain('soapinamicrowave');
    expect(bw.startsWith('MIT License')).toBe(true);
    expect(bw).toContain('brays-packs');
  });

  it('never ships anything from a models folder', () => {
    const bad = existsSync(PUB) ? walk(PUB).filter((f) => /(^|[\\/])models?([\\/]|$)/i.test(relative(PUB, f))) : [];
    expect(bad).toEqual([]);
  });
});
