import type { FlowBuildCtx } from './graph';

/**
 * Mechanical arms (v3a Task 3): one arm node, edges from TAKE points to the arm and from the arm to DEPOSIT points.
 * Use `takeFrom(ctx, node, arm)` for points the arm takes from (a depot under a press hands items out through the press;
 * under a deployer/spout the arm is fed by that block). Belt positions map to the belt range node at that segment.
 * Task 2: no-op.
 */
export function addArmEdges(ctx: FlowBuildCtx): void {
  void ctx;
}
