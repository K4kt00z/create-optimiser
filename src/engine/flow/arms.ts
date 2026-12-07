import type { FlowBuildCtx } from './graph';

/**
 * Mechanical arms (v3a Task 3): one arm node, edges from TAKE points to the arm and from the arm to DEPOSIT points.
 * Use `outputOf(ctx, node)` for points the arm takes from (a depot under a press hands items out through the press).
 * Task 2: no-op.
 */
export function addArmEdges(ctx: FlowBuildCtx): void {
  void ctx;
}
