import { machineRate } from '../machines/rates';

/** Item capacities in items/min (Create 6.0.10); full stacks of 64 assumed unless a stack size is passed. */
const TPM = 1200; // ticks per minute

/** Belt: speed |rpm|/480 blocks/tick, one item per block (BeltBlockEntity.getBeltMovementSpeed, BeltInventory). */
export function beltCapacity(rpm: number, stack = 64): number {
  return (Math.abs(rpm) / 480) * TPM * stack;
}

/**
 * Funnel: one extraction per `timer` ticks (CLogistics.defaultExtractionTimer = 8). `amount` is the items per extraction;
 * default is a full stack. FunnelBlockEntity.getAmountToExtract (FunnelBlockEntity.java:235-242): without an active
 * filter (andesite funnels never have one, supportsFiltering :299) an extracting funnel takes 1 item, so pass 1 for
 * andesite and the filter's FilterAmount for brass.
 */
export function funnelCapacity(amount?: number, timer = 8, stack = 64): number {
  return (TPM / timer) * (amount ?? stack);
}

/** Brass tunnel: one transfer per `timer` ticks (CLogistics.brassTunnelTimer = 10). */
export function brassTunnelCapacity(timer = 10, stack = 64): number {
  return (TPM / timer) * stack;
}

/** Chute: |motion| blocks/tick, one item per block (ChuteBlockEntity.getItemMotion). */
export function chuteCapacity(motionBlocksPerTick: number, stack = 64): number {
  return Math.abs(motionBlocksPerTick) * TPM * stack;
}

/**
 * Mechanical arm. A move takes T = ceil(1024 / min(256, |rpm|)) ticks (ArmBlockEntity.tickMovementProgress, :196-203).
 * Pinned from ArmBlockEntity.tick (:126-153) and lazyTick (:156-167): after a deposit the arm is in SEARCH_INPUTS with
 * progress 0 and only calls searchForItem once progress reaches 1, i.e. one full extra T; after a pickup the output
 * search runs in lazyTick once progress >= .5, best case ceil(T/2) extra ticks. Cycle = 2 moves + T + ceil(T/2)
 * (an upper bound on throughput; the real cycle can be longer when the lazy tick misses).
 */
export const ARM_EXTRA_SEARCH_FRACTION = 1.5;
export function armCapacity(rpm: number, stack = 64): number {
  const s = Math.min(256, Math.abs(rpm));
  if (!(s > 0)) return 0;
  const T = Math.ceil(1024 / s);
  const cycle = 2 * T + T + Math.ceil(T / 2);
  return (TPM / cycle) * stack;
}

/** Processing machine: v1 ops/min x 1 item per op (assumed). 0 when stopped or not modelled. */
export function machineCapacity(machine: string, rpm: number): number {
  return machineRate(machine, rpm)?.opsPerMin ?? 0;
}
