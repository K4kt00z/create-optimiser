import { describe, expect, it } from 'vitest';
import type { FlowLine, FlowReport } from '../../src/engine/flow/analyze';
import { blockRateTexts, fedFromText, flowHeadline, fmtRate, lineAssumed, lineBlocks, otherLimitsText, partialTexts } from '../../src/ui/flowText';
import { posKey } from '../../src/engine/types';

const PRESS = 'create:mechanical_press';
const line = (over: Partial<FlowLine>): FlowLine => ({
  id: 0, nodes: [], atMost: 38.71, otherLimits: [], partial: [], ifFedFully: false, assumed: false, path: [], ...over,
});

describe('fmtRate', () => {
  it('marks rounded numbers with ≈ and groups thousands', () => {
    expect(fmtRate(38.71)).toBe('≈38.7');
    expect(fmtRate(150)).toBe('150');
    expect(fmtRate(10240)).toBe('10,240');
    expect(fmtRate(2.5)).toBe('2.5');
    expect(fmtRate(Infinity)).toBe('no limit');
  });
});

describe('flowHeadline', () => {
  it('single limiting block', () => {
    const l = line({
      limitedBy: { nodes: [4], combined: 38.71 },
      limitedByBlocks: [{ id: PRESS, pos: [3, 2, 1], capacity: 38.71, source: 'assumed' }],
    });
    expect(flowHeadline(l)).toBe('At most ≈38.7 items/min — limited by mechanical press at 3, 2, 1');
  });

  it('group of equal shares', () => {
    const l = line({
      atMost: 77.42,
      limitedBy: { nodes: [6, 7], combined: 77.42, share: { of: 2 } },
      limitedByBlocks: [
        { id: PRESS, pos: [3, 2, 5], capacity: 38.71, source: 'assumed' },
        { id: PRESS, pos: [3, 2, 1], capacity: 38.71, source: 'assumed' },
      ],
    });
    expect(flowHeadline(l)).toBe(
      'At most ≈77.4 items/min — limited by 2 mechanical presses at 3, 2, 5 and 3, 2, 1 (each 1 of 2 equal shares), together at most ≈77.4/min',
    );
  });

  it('one share of a splitter', () => {
    const l = line({
      atMost: 0,
      limitedBy: { nodes: [3], combined: 0, share: { of: 3 } },
      limitedByBlocks: [{ id: 'create:belt', pos: [1, 0, 0], capacity: 0, source: 'file' }],
    });
    expect(flowHeadline(l)).toBe('At most 0 items/min — limited by belt at 1, 0, 0 (1 of 3 equal shares), together at most 0/min');
  });

  it('one unequal share of an andesite tunnel', () => {
    const l = line({
      atMost: 39.96,
      limitedBy: { nodes: [6], combined: 39.96, share: { of: 3, part: 62, den: 64 } },
      limitedByBlocks: [{ id: PRESS, pos: [5, 2, 3], capacity: 38.71, source: 'assumed' }],
    });
    expect(flowHeadline(l)).toBe(
      'At most ≈40 items/min — limited by mechanical press at 5, 2, 3 (gets 62 of every 64 items), together at most ≈40/min',
    );
    expect(otherLimitsText(line({ otherLimits: [{ nodes: [3], combined: 128, share: { of: 3, part: 1, den: 64 }, blocks: [{ id: 'create:belt', pos: [3, 0, 4] }] }] })))
      .toBe('Other limits: belt at 3, 0, 4 (gets 1 of every 64 items): together 128/min');
  });

  it('followed bound when feeds sit upstream of a storage (no fed-by note on the line)', () => {
    const l = line({
      atMost: 80, ifFedFully: true,
      followed: { atMost: 0, limitedBy: { nodes: [1], combined: 0 }, limitedByBlocks: [{ id: 'minecraft:chest', pos: [1, 0, 0], capacity: 0, source: 'file' }] },
    });
    expect(flowHeadline(l)).toBe(
      'At most 0 items/min from followed sources — limited by chest at 1, 0, 0; at most 80/min if the not-followed blocks feeding it upstream are fed fully',
    );
  });

  it('zero with a reason', () => {
    const zero = (reason: string) => line({
      atMost: 0,
      limitedBy: { nodes: [1], combined: 0 },
      limitedByBlocks: [{ id: 'create:belt', pos: [1, 0, 0], capacity: 0, source: 'file', reason }],
    });
    expect(flowHeadline(zero('not moving'))).toBe('At most 0 items/min — belt at 1, 0, 0: not moving');
    expect(flowHeadline(zero('leads nowhere'))).toBe('At most 0 items/min — belt at 1, 0, 0: leads nowhere');
    expect(flowHeadline(zero('output blocked by stone'))).toBe('At most 0 items/min — belt at 1, 0, 0: output blocked by stone');
  });

  it('loop, unbounded, no limiting block', () => {
    expect(flowHeadline(line({ atMost: null }))).toBe('Contains a loop — not analysed');
    expect(flowHeadline(line({ atMost: Infinity }))).toBe('No limit found among followed blocks');
    expect(flowHeadline(line({ atMost: 150 }))).toBe('At most 150 items/min');
  });
});

describe('line details', () => {
  it('other limits', () => {
    const l = line({
      otherLimits: [
        { nodes: [5], combined: 150, blocks: [{ id: 'create:andesite_belt_funnel', pos: [1, 1, 1] }] },
        { nodes: [2], combined: 10240, blocks: [{ id: 'create:belt', pos: [1, 0, 1] }] },
        { nodes: [3], combined: 10240, blocks: [{ id: 'create:belt', pos: [4, 0, 1] }] },
      ],
    });
    expect(otherLimitsText(l)).toBe(
      'Other limits: andesite belt funnel at 1, 1, 1: 150/min · belt at 1, 0, 1: 10,240/min · belt at 4, 0, 1: 10,240/min',
    );
    expect(otherLimitsText(line({}))).toBeUndefined();
  });

  it('other limits: groups, shares, unbounded left out', () => {
    const l = line({
      otherLimits: [
        { nodes: [6, 7], combined: 77.42, share: { of: 2 }, blocks: [{ id: PRESS, pos: [3, 2, 5] }, { id: PRESS, pos: [3, 2, 1] }] },
        { nodes: [8, 9], combined: 300, blocks: [{ id: 'create:depot', pos: [0, 0, 0] }, { id: 'create:chute', pos: [1, 0, 0] }] },
        { nodes: [10], combined: Infinity, blocks: [{ id: 'create:belt', pos: [2, 0, 0] }] },
      ],
    });
    expect(otherLimitsText(l)).toBe(
      'Other limits: 2 mechanical presses at 3, 2, 5 and 3, 2, 1 (each 1 of 2 equal shares): together ≈77.4/min · ' +
      'depot at 0, 0, 0 and chute at 1, 0, 0: together 300/min',
    );
    expect(otherLimitsText(line({ otherLimits: [{ nodes: [1], combined: Infinity, blocks: [{ id: 'create:belt', pos: [0, 0, 0] }] }] })))
      .toBeUndefined();
  });

  it('partial lines', () => {
    const l = line({
      atMost: 150, ifFedFully: true,
      partial: [
        { kind: 'continues', id: 'create:weighted_ejector', pos: [4, 0, 1] },
        { kind: 'fed_by', id: 'create:deployer', pos: [0, 0, 0] },
        { kind: 'loop', id: 'create:belt', pos: [0, 0, 0] },
      ],
    });
    expect(partialTexts(l)).toEqual([
      'continues into weighted ejector at 4, 0, 1 (not followed)',
      'fed by deployer at 0, 0, 0 (not followed) — at most 150/min if fed fully',
    ]);
  });

  it('the "if fed fully" bound once, on the last fed-by note', () => {
    const l = line({
      atMost: 60, ifFedFully: true,
      partial: [
        { kind: 'fed_by', id: 'create:deployer', pos: [0, 0, 0] },
        { kind: 'fed_by', id: 'create:deployer', pos: [1, 0, 0] },
      ],
    });
    expect(partialTexts(l)).toEqual([
      'fed by deployer at 0, 0, 0 (not followed)',
      'fed by deployer at 1, 0, 0 (not followed) — at most 60/min if fed fully',
    ]);
  });

  it('fed from a storage', () => {
    const l = line({ fedFrom: { storage: [2, 0, 0], line: 1, lines: [1], atMost: 150 } });
    expect(fedFromText(l, () => 'minecraft:chest')).toBe('fed from chest at 2, 0, 0, which receives at most 150/min from Line 2');
    const m = line({ fedFrom: { storage: [2, 0, 0], line: 0, lines: [0, 2], atMost: 38.71 } });
    expect(fedFromText(m, () => undefined)).toBe('fed from storage at 2, 0, 0, which receives at most ≈38.7/min from Lines 1 and 3');
    const u = line({ fedFrom: { storage: [2, 0, 0], line: 1, lines: [1], atMost: Infinity } });
    expect(fedFromText(u, () => 'minecraft:chest')).toBe('fed from chest at 2, 0, 0, filled by Line 2 (no limit found)');
    const v = line({ fedFrom: { storage: [2, 0, 0], line: 0, lines: [0, 1], atMost: Infinity } });
    expect(fedFromText(v, () => 'minecraft:chest')).toBe('fed from chest at 2, 0, 0, filled by Lines 1 and 2 (no limit found)');
  });

  it('assumed via a storage supply', () => {
    expect(lineAssumed(line({}))).toBe(false);
    expect(lineAssumed(line({ limitedByBlocks: [{ id: 'minecraft:chest', pos: [0, 0, 0], capacity: 5, source: 'assumed' }] }))).toBe(true);
  });

  it('block rates for the selection panel', () => {
    const r: FlowReport = {
      lines: [], warnings: [], arrows: [],
      blockRates: [{ pos: [1, 0, 0], line: 0, itemsPerMin: 38.71 }, { pos: [1, 0, 0], line: 2, itemsPerMin: 150 }, { pos: [2, 0, 0], line: 0, itemsPerMin: 1 }],
    };
    expect(blockRateTexts(r, posKey, '1,0,0')).toEqual(['Items: at most ≈38.7/min (Line 1)', 'Items: at most 150/min (Line 3)']);
  });

  it('block rates: unbounded and loop lines', () => {
    const r: FlowReport = {
      lines: [line({ id: 1, atMost: null, path: [{ kind: 'belt', id: 'create:belt', pos: [5, 0, 0] }] })],
      warnings: [], arrows: [],
      blockRates: [{ pos: [1, 0, 0], line: 0, itemsPerMin: Infinity }],
    };
    expect(blockRateTexts(r, posKey, '1,0,0')).toEqual(['Items: no limit found (Line 1)']);
    expect(blockRateTexts(r, posKey, '5,0,0')).toEqual(['Items: not analysed (loop, Line 2)']);
    expect(blockRateTexts(r, posKey, '9,0,0')).toEqual([]);
  });
});

describe('lineBlocks', () => {
  it("a line's blocks: every block with a rate on the line plus its path (outside steps left out), once each", () => {
    const r: FlowReport = {
      lines: [
        line({ id: 0, path: [
          { kind: 'storage', id: 'minecraft:chest', pos: [0, 1, 1] }, { kind: 'belt', id: 'create:belt', pos: [1, 0, 1] },
          { kind: 'outside', id: 'outside', pos: [9, -1, 1] },
        ] }),
        line({ id: 1, atMost: null, path: [{ kind: 'belt', id: 'create:belt', pos: [5, 0, 0] }] }),
      ],
      warnings: [], arrows: [],
      blockRates: [{ pos: [1, 0, 1], line: 0, itemsPerMin: 5 }, { pos: [2, 0, 1], line: 0, itemsPerMin: 5 }, { pos: [7, 0, 0], line: 1, itemsPerMin: 1 }],
    };
    expect(lineBlocks(r, 0).map(posKey)).toEqual(['1,0,1', '2,0,1', '0,1,1']);
    expect(lineBlocks(r, 1).map(posKey)).toEqual(['7,0,0', '5,0,0']);
    expect(lineBlocks(r, 5)).toEqual([]);
  });
});
