import { describe, expect, it } from 'vitest';
import type { FlowLine, FlowReport } from '../../src/engine/flow/analyze';
import { blockRateTexts, fedFromText, flowHeadline, fmtRate, lineAssumed, otherLimitsText, partialTexts } from '../../src/ui/flowText';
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

  it('zero with a reason', () => {
    const l = line({
      atMost: 0,
      limitedBy: { nodes: [1], combined: 0 },
      limitedByBlocks: [{ id: 'create:belt', pos: [1, 0, 0], capacity: 0, source: 'file', reason: 'not moving' }],
    });
    expect(flowHeadline(l)).toBe('At most 0 items/min — belt at 1, 0, 0 is not moving');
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
        { nodes: [2, 3], combined: 10240, blocks: [{ id: 'create:belt', pos: [1, 0, 1] }, { id: 'create:belt', pos: [4, 0, 1] }] },
      ],
    });
    expect(otherLimitsText(l)).toBe('Other limits: andesite belt funnel 150/min · 2 belts 10,240/min');
    expect(otherLimitsText(line({}))).toBeUndefined();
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

  it('fed from a storage', () => {
    const l = line({ fedFrom: { storage: [2, 0, 0], line: 1, lines: [1], atMost: 150 } });
    expect(fedFromText(l, () => 'minecraft:chest')).toBe('fed from chest at 2, 0, 0, which receives at most 150/min from Line 2');
    const m = line({ fedFrom: { storage: [2, 0, 0], line: 0, lines: [0, 2], atMost: 38.71 } });
    expect(fedFromText(m, () => undefined)).toBe('fed from storage at 2, 0, 0, which receives at most ≈38.7/min from Lines 1 and 3');
  });

  it('assumed via a storage supply', () => {
    expect(lineAssumed(line({}))).toBe(false);
    expect(lineAssumed(line({ limitedByBlocks: [{ id: 'minecraft:chest', pos: [0, 0, 0], capacity: 5, source: 'assumed' }] }))).toBe(true);
  });

  it('block rates for the selection panel', () => {
    const r: FlowReport = {
      lines: [], warnings: [],
      blockRates: [{ pos: [1, 0, 0], line: 0, itemsPerMin: 38.71 }, { pos: [1, 0, 0], line: 2, itemsPerMin: 150 }, { pos: [2, 0, 0], line: 0, itemsPerMin: 1 }],
    };
    expect(blockRateTexts(r, posKey, '1,0,0')).toEqual(['Items: at most ≈38.7/min (Line 1)', 'Items: at most 150/min (Line 3)']);
  });
});
