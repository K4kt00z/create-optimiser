import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runSuggestions, combine, alsoLines, COMBINE_REASON, type SuggestEvent, type Suggestion } from '../../../src/engine/improve/suggest';
import { handleMessage, type WorkerReply } from '../../../src/engine/improve/worker';
import { analyze } from '../../../src/engine/analyze';
import { applyEdits } from '../../../src/engine/improve/edits';
import { readRaw, applyRawEdits, writeRaw } from '../../../src/engine/improve/rawfile';
import { parseSchematic } from '../../../src/engine/nbt/parse';
import { posKey, type BlockInstance, type Schematic, type Vec3 } from '../../../src/engine/types';
import type { Category } from '../../../src/engine/improve/types';
import { fixtures, FIXTURE_DIR } from '../../fixtures-src/fixtures';
import { buildStructureNbt, type StructureSpec } from '../../helpers/structure';

const bytesOf = (name: string) => new Uint8Array(readFileSync(resolve(FIXTURE_DIR, `${name}.nbt`)));
const load = (name: string) => parseSchematic(bytesOf(name));

async function collect(s: Schematic, o?: Parameters<typeof runSuggestions>[1]) {
  const events: SuggestEvent[] = [];
  for await (const e of runSuggestions(s, o)) events.push(e);
  const suggestions = events.flatMap((e) => (e.type === 'suggestion' ? [e.suggestion] : []));
  const rejections = events.flatMap((e) => (e.type === 'rejected' ? [e.rejection] : []));
  return { events, suggestions, rejections };
}

const counts = (sugs: Suggestion[]) => {
  const m = new Map<Category, number>();
  for (const s of sugs) m.set(s.category, (m.get(s.category) ?? 0) + 1);
  return [...m].map(([category, count]) => ({ category, count })).sort((a, b) => (a.category < b.category ? -1 : 1));
};

const sortBlocks = (bs: BlockInstance[]) => [...bs].sort((a, b) => (posKey(a.pos) < posKey(b.pos) ? -1 : 1));

describe('runSuggestions: fixtures', () => {
  for (const f of fixtures.filter((x) => x.expected.suggestions)) {
    it(f.name, async () => {
      const { events, suggestions } = await collect(await load(f.name));
      expect(events[0].type).toBe('total');
      expect(events[events.length - 1]).toEqual({ type: 'done' });
      const want = [...f.expected.suggestions!].sort((a, b) => (a.category < b.category ? -1 : 1));
      expect(counts(suggestions)).toEqual(want);
      for (const s of suggestions) expect(s.effect).toBeDefined();
    });
  }

  it('total counts every candidate; each is then reported once at most', async () => {
    const { events } = await collect(await load('gearbox_to_belt'));
    const total = events[0];
    expect(total.type).toBe('total');
    const reported = events.filter((e) => e.type === 'suggestion' || e.type === 'rejected').length;
    expect(reported).toBeLessThanOrEqual((total as { count: number }).count);
    expect(reported).toBeGreaterThan(0);
  });

  it('gearbox_to_belt: the gearbox swap is rejected because it reverses the belt', async () => {
    const { rejections } = await collect(await load('gearbox_to_belt'));
    expect(rejections).toHaveLength(1);
    expect(rejections[0].title).toMatch(/^Replace gearbox at 1, 0, 2/);
    expect(rejections[0].reasons).toContain('reverses create:belt');
  });

  it('gearbox_to_belt: the motor raise warns that the belt runs faster', async () => {
    const { suggestions } = await collect(await load('gearbox_to_belt'));
    const sp = suggestions.find((s) => s.category === 'speed')!;
    expect(sp.effect.alsoFaster).toEqual([{ id: 'create:belt', count: 2 }]);
    expect(sp.warnings).toContain('Also faster: 2 belts — items may arrive faster than the next machine handles.');
  });

  it('motor_and_controller: both speed suggestions share one exclusive group', async () => {
    const { suggestions } = await collect(await load('motor_and_controller'));
    const sp = suggestions.filter((s) => s.category === 'speed');
    expect(sp).toHaveLength(2);
    expect(sp[0].exclusiveGroup).toBeDefined();
    expect(sp[0].exclusiveGroup).toBe(sp[1].exclusiveGroup);
    expect(sp.map((s) => s.title).sort()).toEqual([
      expect.stringMatching(/^Raise creative motor at 0, 0, 0 from 16 to \d+ RPM \(creative-only\)$/),
      expect.stringMatching(/^Raise speed controller at 2, 0, 0 from 16 to \d+ RPM$/),
    ]);
  });

  it('controller_headroom: the effect shows the presses faster', async () => {
    const { suggestions } = await collect(await load('controller_headroom'));
    const e = suggestions[0].effect;
    expect(e.machines).toHaveLength(2);
    for (const m of e.machines) expect(m.opsAfter!).toBeGreaterThan(m.opsBefore!);
    // the cog and the last press have shaft faces leaving the structure: whatever they drive outside runs faster too
    expect(suggestions[0].warnings).toEqual([
      'Also faster: something outside the structure — items may arrive faster than the next machine handles.',
    ]);
  });

  it('drops a speed raise that changes no machine and nothing unmodelled', async () => {
    // motor → shaft → speed controller → shaft → press: raising the motor only speeds up the controller's input shaft
    const s: Schematic = {
      size: [5, 1, 1],
      blocks: [
        { pos: [0, 0, 0], id: 'create:creative_motor', props: { facing: 'east' }, nbt: { ScrollValue: 16 } },
        { pos: [1, 0, 0], id: 'create:shaft', props: { axis: 'x' } },
        { pos: [2, 0, 0], id: 'create:rotation_speed_controller', props: { horizontal_axis: 'x' }, nbt: { ScrollValue: 256 } },
        { pos: [2, 1, 0], id: 'create:large_cogwheel', props: { axis: 'z' } },
        { pos: [3, 1, 0], id: 'create:mechanical_press', props: { horizontal_facing: 'east' } },
      ],
    };
    const { suggestions, rejections } = await collect(s);
    expect(suggestions.filter((x) => x.category === 'speed' && x.key === 'speed:0,0,0')).toEqual([]);
    expect(rejections.filter((x) => x.title.startsWith('Raise creative motor'))).toEqual([]);
  });

  it('can be cancelled between candidates', async () => {
    const gen = runSuggestions(await load('motor_and_controller'));
    const first = await gen.next();
    expect(first.value).toMatchObject({ type: 'total' });
    await gen.return(undefined);
    expect((await gen.next()).done).toBe(true);
  });
});

describe('alsoLines', () => {
  it('formats faster and slower lists', () => {
    expect(alsoLines({
      machines: [], networks: [], materials: [],
      alsoFaster: [{ id: 'create:belt', count: 2 }, { id: 'create:encased_fan', count: 1 }],
      alsoSlower: [{ id: 'create:mechanical_saw', count: 3 }],
    })).toEqual([
      'Also faster: 2 belts, 1 encased fan — items may arrive faster than the next machine handles.',
      'Also slower: 3 mechanical saws.',
    ]);
    expect(alsoLines({ machines: [], networks: [], materials: [], alsoFaster: [], alsoSlower: [] })).toEqual([]);
  });

  it('names unsupported/addon blocks and something outside the structure', () => {
    expect(alsoLines({
      machines: [], networks: [], materials: [], alsoSlower: [],
      alsoFaster: [
        { id: 'create:sequenced_gearshift', count: 1 }, { id: 'createaddition:alternator', count: 1 },
        { id: 'outside the structure', count: 2 },
      ],
    })).toEqual([
      'Also faster: 1 sequenced gearshift, 1 alternator, something outside the structure — items may arrive faster than the next machine handles.',
    ]);
  });

  it('a motor raise next to a sequenced gearshift and an addon block warns about them (p3)', async () => {
    const B = (pos: Vec3, id: string, props: Record<string, string>, nbt?: Record<string, unknown>): BlockInstance =>
      ({ pos, id, props, ...(nbt ? { nbt } : {}) });
    const s: Schematic = { size: [3, 1, 4], blocks: [
      B([0, 0, 1], 'create:creative_motor', { facing: 'east' }, { ScrollValue: 16 }),
      B([1, 0, 1], 'create:gearbox', { axis: 'y' }),
      B([2, 0, 1], 'create:mechanical_press', { horizontal_facing: 'east' }),
      B([1, 0, 2], 'create:shaft', { axis: 'z' }), B([1, 0, 3], 'createaddition:alternator', { facing: 'north' }),
      B([1, 0, 0], 'create:sequenced_gearshift', { horizontal_axis: 'z', vertical: 'false' }),
    ] };
    const { suggestions } = await collect(s);
    const sp = suggestions.find((x) => x.category === 'speed')!;
    expect(sp.warnings).toContain(
      'Also faster: 1 sequenced gearshift, 1 alternator, something outside the structure — items may arrive faster than the next machine handles.',
    );
  });
});

describe('combine', () => {
  /** motor → gearbox → press on z = 1, and a dead-end brass-encased shaft spur off the gearbox */
  const deadBrass = (): StructureSpec => ({ size: [4, 1, 4], blocks: [
    { pos: [0, 0, 1], id: 'create:creative_motor', props: { facing: 'east' }, nbt: { ScrollValue: 16 } },
    { pos: [1, 0, 1], id: 'create:gearbox', props: { axis: 'y' } },
    { pos: [2, 0, 1], id: 'create:mechanical_press', props: { horizontal_facing: 'east' } },
    { pos: [1, 0, 2], id: 'create:brass_encased_shaft', props: { axis: 'z' } },
  ] });

  it('casing swap + unused removal of the same block: the removal wins, and the download has the block removed', async () => {
    const bytes = await buildStructureNbt(deadBrass());
    const s = await parseSchematic(bytes);
    const { suggestions } = await collect(s);
    const casing = suggestions.find((x) => x.key === 'casing:create:brass_encased_shaft')!;
    const unused = suggestions.find((x) => x.category === 'tidy')!;
    expect(casing).toBeDefined();
    expect(unused.blocks).toEqual([[1, 0, 2]]);
    for (const chosen of [[casing, unused], [unused, casing]]) {
      const res = combine(s, undefined, chosen);
      expect(res.reasons).toEqual([]);
      expect(res.ok).toBe(true);
      expect(res.edits).toEqual([{ kind: 'remove-block', pos: [1, 0, 2] }]);
      expect(res.effect.materials).toEqual([{ id: 'create:brass_encased_shaft', delta: -1 }]);
      const re = await parseSchematic(await writeRaw(applyRawEdits(await readRaw(bytes), res.edits)));
      expect(re.blocks.map((b) => posKey(b.pos)).sort()).toEqual(['0,0,1', '1,0,1', '2,0,1']);
    }
  });

  it('an internal failure reads "These changes can\'t be combined", not the raw error', async () => {
    const s = await parseSchematic(await buildStructureNbt(deadBrass()));
    const { suggestions } = await collect(s);
    const bogus: Suggestion = { ...suggestions[0], key: 'bogus', edits: [{ kind: 'set-nbt-int', pos: [3, 0, 3], tag: 'X', value: 1 }] };
    const res = combine(s, undefined, [suggestions[0], bogus]);
    expect(res.ok).toBe(false);
    expect(res.reasons).toEqual([COMBINE_REASON]);
    expect(COMBINE_REASON).toBe("These changes can't be combined");
    expect(res.involved.sort()).toEqual([suggestions[0].key, 'bogus'].sort());
  });

  it('reuses a before-report when given one (same result as analysing again)', async () => {
    const s = await load('controller_headroom');
    const { suggestions } = await collect(s);
    expect(combine(s, undefined, suggestions, analyze(s))).toEqual(combine(s, undefined, suggestions));
  });

  it('casing + trim on padded_with_entity is ok and the written file re-analyses to the combined effect', async () => {
    const bytes = bytesOf('padded_with_entity');
    const s = await parseSchematic(bytes);
    const { suggestions } = await collect(s);
    const chosen = suggestions.filter((x) => x.category === 'cost' || x.category === 'size');
    expect(chosen).toHaveLength(2);
    // chosen in the "wrong" order: combine still puts the trim last
    const trim = chosen.find((x) => x.category === 'size')!;
    const casing = chosen.find((x) => x.category === 'cost')!;
    const res = combine(s, undefined, [trim, casing]);
    expect(res.reasons).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.edits[res.edits.length - 1].kind).toBe('trim');
    expect(res.effect.size).toEqual({ before: [4, 2, 1], after: [3, 1, 1], offset: [1, 1, 0] });
    expect(res.effect.materials).toEqual([
      { id: 'create:andesite_encased_shaft', delta: 1 },
      { id: 'create:brass_encased_shaft', delta: -1 },
    ]);

    const written = await writeRaw(applyRawEdits(await readRaw(bytes), res.edits));
    const re = await parseSchematic(written);
    const expected = applyEdits(s, res.edits);
    expect(re.size).toEqual(expected.size);
    expect(sortBlocks(re.blocks)).toEqual(sortBlocks(expected.blocks));
    expect(re.entities).toEqual([{ pos: [1.5, 0, 0.5], blockPos: [1, 0, 0] }]);

    const before = analyze(s);
    const after = analyze(re);
    const mat = new Map(before.materials.map((m) => [m.id, m.count]));
    for (const d of res.effect.materials) mat.set(d.id, (mat.get(d.id) ?? 0) + d.delta);
    expect(after.materials).toEqual([...mat].filter(([, c]) => c !== 0).map(([id, count]) => ({ id, count }))
      .sort((a, b) => (a.id < b.id ? -1 : 1)));
    expect(after.size).toEqual(res.effect.size!.after);
    expect(after.machines.map((m) => [m.id, m.rpm, m.rate?.opsPerMin]))
      .toEqual(before.machines.map((m) => [m.id, m.rpm, m.rate?.opsPerMin]));
  });

  it('two speed suggestions sharing a group are refused', async () => {
    const s = await load('motor_and_controller');
    const { suggestions } = await collect(s);
    const sp = suggestions.filter((x) => x.category === 'speed');
    expect(sp).toHaveLength(2);
    const res = combine(s, undefined, sp);
    expect(res.ok).toBe(false);
    expect(res.reasons).toEqual(['pick only one speed change per network']);
    expect(res.involved.sort()).toEqual(sp.map((x) => x.key).sort());
  });

  it('a single speed suggestion combines to its own effect', async () => {
    const s = await load('controller_headroom');
    const { suggestions } = await collect(s);
    const res = combine(s, undefined, suggestions);
    expect(res.ok).toBe(true);
    expect(res.effect).toEqual(suggestions[0].effect);
    expect(res.involved).toEqual([]);
  });

  it('enforces the stress fill limit on pools of chosen speed suggestions', async () => {
    const s = await load('controller_headroom');
    const { suggestions } = await collect(s);
    const sp = suggestions[0];
    // a raise that verify alone accepts (not overstressed) but that leaves no 10% spare on an assumed pool:
    // drop the wheels' FlowScore so capacity is assumed, and set the controller to the 100% bound
    const assumed: Schematic = { ...s, blocks: s.blocks.map((b) => (b.id === 'create:water_wheel' ? { ...b, nbt: {} } : b)) };
    const r = analyze(assumed);
    expect(r.networks.some((n) => n.assumed)).toBe(true);
    let v = 16;
    for (let x = 17; x <= 256; x++) {
      const a = analyze(applyEdits(assumed, [{ kind: 'set-nbt-int', pos: [5, 0, 0], tag: 'ScrollValue', value: x }]));
      if (a.networks.some((n) => n.overstressed)) break;
      v = x;
    }
    const forced: Suggestion = { ...sp, edits: [{ kind: 'set-nbt-int', pos: [5, 0, 0], tag: 'ScrollValue', value: v }] };
    const res = combine(assumed, undefined, [forced]);
    expect(res.ok).toBe(false);
    expect(res.reasons).toEqual(['uses more stress than allowed']);
    expect(res.involved).toEqual([sp.key]);
  });

  it('nothing chosen is ok with an empty effect', async () => {
    const s = await load('motor_press');
    const res = combine(s, undefined, []);
    expect(res).toMatchObject({ ok: true, reasons: [], involved: [], edits: [] });
    expect(res.effect).toMatchObject({ machines: [], networks: [], materials: [] });
  });

  it('orders edits: removals, swaps, settings, trim', async () => {
    const s = await load('dangling_shafts');
    const { suggestions } = await collect(s);
    const tidy = suggestions.find((x) => x.category === 'tidy')!;
    const fake: Suggestion = {
      ...tidy, key: 'x', edits: [{ kind: 'set-block', pos: [1, 0, 0], id: 'create:gearbox', props: { axis: 'y' }, keepNbt: true }],
    };
    const res = combine(s, undefined, [fake, tidy]);
    expect(res.edits.map((e) => e.kind)).toEqual(['remove-block', 'remove-block', 'set-block']);
  });
});

describe('worker handleMessage', () => {
  it('posts every event tagged with the run id', async () => {
    const posted: WorkerReply[] = [];
    await handleMessage({ type: 'run', bytes: bytesOf('brass_casings'), overrides: undefined, runId: 1 }, (r) => posted.push(r));
    expect(posted.every((p) => p.runId === 1)).toBe(true);
    expect(posted[0].event.type).toBe('total');
    expect(posted[posted.length - 1].event).toEqual({ type: 'done' });
    expect(posted.some((p) => p.event.type === 'suggestion')).toBe(true);
  });

  it('a newer run aborts the older one', async () => {
    const posted: WorkerReply[] = [];
    const post = (r: WorkerReply) => posted.push(r);
    const a = handleMessage({ type: 'run', bytes: bytesOf('motor_and_controller'), overrides: undefined, runId: 1 }, post);
    const b = handleMessage({ type: 'run', bytes: bytesOf('brass_casings'), overrides: undefined, runId: 2 }, post);
    await Promise.all([a, b]);
    expect(posted.some((p) => p.runId === 2 && p.event.type === 'done')).toBe(true);
    expect(posted.some((p) => p.runId === 1 && p.event.type === 'done')).toBe(false);
    expect(posted.filter((p) => p.runId === 1 && (p.event.type === 'suggestion' || p.event.type === 'rejected'))).toEqual([]);
  });

  it('reports an unreadable file as an error event', async () => {
    const posted: WorkerReply[] = [];
    await handleMessage({ type: 'run', bytes: new Uint8Array([1, 2, 3]), overrides: undefined, runId: 7 }, (r) => posted.push(r));
    expect(posted).toHaveLength(1);
    expect(posted[0].runId).toBe(7);
    expect(posted[0].event.type).toBe('error');
    expect((posted[0].event as { message: string }).message).toBeTruthy();
  });

  it('a run that throws after parsing posts one error event and nothing after it', async () => {
    const posted: WorkerReply[] = [];
    async function* failing(): AsyncGenerator<SuggestEvent> {
      yield { type: 'total', count: 3 };
      throw new Error('boom');
    }
    await expect(handleMessage({ type: 'run', bytes: bytesOf('brass_casings'), overrides: undefined, runId: 9 },
      (r) => posted.push(r), failing)).resolves.toBeUndefined();
    expect(posted).toEqual([
      { runId: 9, event: { type: 'total', count: 3 } },
      { runId: 9, event: { type: 'error', message: 'boom' } },
    ]);
  });

  it('a superseded run that throws posts nothing', async () => {
    const posted: WorkerReply[] = [];
    async function* failingLater(): AsyncGenerator<SuggestEvent> {
      await new Promise((r) => setTimeout(r, 5));
      throw new Error('late');
    }
    const a = handleMessage({ type: 'run', bytes: bytesOf('brass_casings'), overrides: undefined, runId: 10 }, (r) => posted.push(r), failingLater);
    const b = handleMessage({ type: 'run', bytes: bytesOf('brass_casings'), overrides: undefined, runId: 11 }, (r) => posted.push(r));
    await Promise.all([a, b]);
    expect(posted.filter((p) => p.runId === 10)).toEqual([]);
    expect(posted.some((p) => p.runId === 11 && p.event.type === 'done')).toBe(true);
  });
});

describe('performance', () => {
  it('large build is fast', async () => {
    // 20 lines of 100 kinetic blocks (motor, shafts, one brass-encased, a gearbox with a 1-shaft spur, press),
    // under 200,000 stone
    const blocks: BlockInstance[] = [];
    const LINES = 20, LEN = 100;
    for (let i = 0; i < LINES; i++) {
      const z = 3 * i;
      const at = (x: number): Vec3 => [x, 0, z];
      blocks.push({ pos: at(0), id: 'create:creative_motor', props: { facing: 'east' }, nbt: { ScrollValue: 64 } });
      for (let x = 1; x < LEN - 1; x++) {
        if (x === 10) blocks.push({ pos: at(x), id: 'create:brass_encased_shaft', props: { axis: 'x' } });
        else if (x === 50) blocks.push({ pos: at(x), id: 'create:gearbox', props: { axis: 'y' } });
        else blocks.push({ pos: at(x), id: 'create:shaft', props: { axis: 'x' } });
      }
      blocks.push({ pos: at(LEN - 1), id: 'create:mechanical_press', props: { horizontal_facing: 'east' } });
      blocks.push({ pos: [50, 0, z + 1], id: 'create:shaft', props: { axis: 'z' } }); // dangling spur (2000th+ block)
    }
    expect(blocks.length).toBeGreaterThanOrEqual(2000);
    for (let x = 0; x < 100; x++) for (let y = 1; y <= 40; y++) for (let z = 0; z < 50; z++) {
      blocks.push({ pos: [x, y, z], id: 'minecraft:stone', props: {} });
    }
    const s: Schematic = { size: [100, 41, 3 * LINES], blocks };
    expect(blocks.filter((b) => b.id === 'minecraft:stone')).toHaveLength(200_000);

    const t0 = performance.now();
    const { events, suggestions } = await collect(s);
    const ms = performance.now() - t0;
    console.log(`large build: ${events.length} events in ${ms.toFixed(0)} ms`);
    expect(events[events.length - 1]).toEqual({ type: 'done' });
    expect(suggestions.some((x) => x.category === 'cost')).toBe(true);
    expect(suggestions.filter((x) => x.category === 'tidy')).toHaveLength(LINES);
    // Budget 5 s (spec); about 2.6 s on the dev container, so roughly 2× margin. The vitest timeout is well above the
    // budget so a slow CI run fails on this assertion (with the measured time), not on a timeout.
    expect(ms).toBeLessThan(5000);
  }, 20_000);
});
