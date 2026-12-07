import type { FlowBuildCtx } from './graph';

/**
 * Chutes, smart chutes and encased fans driving them (v3a Task 3). Called by buildFlowGraph after the belt, depot,
 * funnel, tunnel, machine and storage nodes exist and before their edges are added, so edges into chute positions
 * resolve to the chute nodes created here. Task 2: no-op.
 */
export function addChuteEdges(ctx: FlowBuildCtx): void {
  void ctx;
}
