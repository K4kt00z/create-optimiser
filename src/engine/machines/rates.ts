import machinesJson from '../../data/machines.json';

/** Processing rate of one machine at a given rotation speed. */
export interface MachineRate { ticksPerOp: number; opsPerMin: number; basis: string; approximate: boolean }

interface MachineEntry { machine: string; baseRecipeTicks?: number; ref: string }
const MACHINES = machinesJson as Record<string, MachineEntry>;

/** Machine key (press, mixer, ...) for a block id, or undefined if the block is not a known processing machine. */
export function machineOf(blockId: string): string | undefined {
  return MACHINES[blockId]?.machine;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const make = (ticksPerOp: number, basis: string, approximate: boolean): MachineRate =>
  ({ ticksPerOp, opsPerMin: 1200 / ticksPerOp, basis, approximate });

/**
 * Processing rate for a machine at `rpm` (Create 6.0.10 formulas). `recipeTicks` overrides the default
 * recipe duration. Returns null when rpm is 0 or the machine's rate is not modelled (drill, deployer, fan, unknown).
 */
export function machineRate(machine: string, rpm: number, recipeTicks?: number): MachineRate | null {
  const s = Math.abs(rpm);
  if (!(s > 0)) return null;
  switch (machine) {
    case 'press': { // PressingBehaviour: step = floor(lerp(clamp(s/512,0,1), 1, 60)); ticks = floor(240/step)+1
      const step = Math.floor(1 + clamp(s / 512, 0, 1) * 59);
      return make(Math.floor(240 / step) + 1, 'per press cycle', true);
    }
    case 'mixer': { // MechanicalMixerBlockEntity
      const ticks = recipeTicks ?? 100;
      const proc = Math.max(Math.floor(Math.log2(Math.floor(512 / s))) * Math.ceil((ticks / 100) * 15) + 1, 1);
      return make(40 + proc, `per mix, ${ticks}-tick recipe`, true);
    }
    case 'millstone': {
      const ticks = recipeTicks ?? 100;
      return make(Math.ceil(ticks / clamp(Math.floor(s / 16), 1, 512)), `per item, ${ticks}-tick recipe`, false);
    }
    case 'crushing_wheel': { // single item: speed clamps to 20 regardless of rpm
      const ticks = recipeTicks ?? 100;
      const stack = Math.ceil(ticks / clamp(((s / 50) * 4) / 6, 0.25, 20));
      return make(Math.ceil(ticks / 20), `per single item; stack of 64: ${stack} ticks`, true);
    }
    case 'saw': {
      const ticks = recipeTicks ?? 50;
      return make(Math.ceil(ticks / clamp(s / 24, 1, 128)), `per item, ${ticks}-tick recipe`, false);
    }
    default:
      return null;
  }
}
