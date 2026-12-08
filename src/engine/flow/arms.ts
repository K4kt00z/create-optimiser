import { readBlockPos } from '../kinetics/graph';
import { posKey, type BlockInstance, type Vec3 } from '../types';
import {
  ENTERS, LEAVES, addEdge, addNode, classify, networkAssumed, outsideNode, stopReason, takeFrom, targetAt, type FlowBuildCtx,
} from './graph';
import { armCapacity } from './rates';
import type { CapSource } from './types';

/*
 * Mechanical arms (v3a Task 3). Java references are relative to com/simibubi/create/ in Create 6.0.10;
 * mechanicalArm/ = content/kinetics/mechanicalArm/.
 */

const ARM = 'create:mechanical_arm';

/** ArmBlockEntity.SelectionMode (mechanicalArm/ArmBlockEntity.java:634-637), by ScrollValue index. */
const ARM_MODES = ['ROUND_ROBIN', 'FORCED_ROUND_ROBIN', 'PREFER_FIRST'] as const;

const FUNNELS = new Set(['create:andesite_funnel', 'create:brass_funnel', 'create:andesite_belt_funnel', 'create:brass_belt_funnel']);
const TUNNELS = new Set(['create:andesite_tunnel', 'create:brass_tunnel']);

/**
 * Arm interaction point types (mechanicalArm/AllArmInteractionPointTypes.java:66-84, canCreatePoint per type):
 * 'take' = TAKE and DEPOSIT work, 'deposit' = DepositOnlyArmInteractionPoint (extract returns EMPTY, :297-316),
 * undefined = the block cannot be a point (ArmInteractionPoint.isValid → type.canCreatePoint, ArmInteractionPoint.java:94-97;
 * the arm skips invalid points, ArmBlockEntity.java:265-267/303-305), e.g. chests.
 */
function pointRole(ctx: FlowBuildCtx, b: BlockInstance): 'take' | 'deposit' | undefined {
  const id = b.id;
  switch (id) {
    case 'create:basin': // BasinType :97-101
    case 'create:mechanical_crafter': // CrafterType :146-150
    case 'create:deployer': // DeployerType :170-174
    case 'create:depot': case 'create:weighted_ejector': case 'create:track_station': // DepotType :182-187
    case 'create:millstone': // MillstoneType :210-214
    case 'create:packager': case 'create:repackager': // PackagerType :222-226
    case 'create:chute': case 'create:smart_chute': // ChuteType :134-138 (AbstractChuteBlock.isChute)
    case 'minecraft:composter': // ComposterType :259-263
    case 'minecraft:jukebox': // JukeboxType :271-275
      return 'take';
    case 'create:blaze_burner': // BlazeBurnerType :122-126 → BlazeBurnerPoint (deposit only)
    case 'create:crushing_wheel_controller': // CrushingWheelsType :158-162 → CrushingWheelPoint (deposit only)
    case 'minecraft:campfire': case 'minecraft:soul_campfire': // CampfireType :247-251 → CampfirePoint
    case 'minecraft:respawn_anchor': // RespawnAnchorType :283-287 → RespawnAnchorPoint
      return 'deposit';
    case 'create:belt': {
      // BeltType :109-114: no tunnel above, canTransportObjects (slope not vertical/sideways, BeltBlock.java:242)
      const above = ctx.byPos.get(posKey([b.pos[0], b.pos[1] + 1, b.pos[2]]));
      if (above && TUNNELS.has(above.id)) return undefined;
      return b.props.slope === 'vertical' || b.props.slope === 'sideways' ? undefined : 'take';
    }
    case 'create:mechanical_saw': // SawType :234-239: facing up and turning
      return b.props.facing === 'up' && (ctx.rpm.get(posKey(b.pos)) ?? 0) !== 0 ? 'take' : undefined;
  }
  // FunnelType :195-201: any funnel that is not extracting and not a PUSHING belt funnel → FunnelPoint (deposit only)
  if (FUNNELS.has(id)) return b.props.extracting === 'true' || b.props.shape === 'pushing' ? undefined : 'deposit';
  // Unknown/addon blocks may register their own point types: followed no further (continues/feeds).
  if (classify(id) === 'not_followed' && !id.startsWith('create:') && !id.startsWith('minecraft:')) return 'take';
  return undefined;
}

/** NBT Pos relative to the arm (ArmInteractionPoint.serialize :155 NbtUtils.writeBlockPos = IntArray; NBTHelper.readBlockPos also reads {X,Y,Z}). */
interface ArmPoint { pos: Vec3; mode: 'DEPOSIT' | 'TAKE' }
function readPoints(arm: BlockInstance): ArmPoint[] {
  const list = arm.nbt?.InteractionPoints;
  if (!Array.isArray(list)) return [];
  const out: ArmPoint[] = [];
  for (const t of list) {
    if (!t || typeof t !== 'object') continue;
    const r = readBlockPos((t as Record<string, unknown>).Pos);
    if (!r) continue;
    // NBTHelper.readEnum (catnip NBTHelper.java:39-52): the constant's name as a string; anything else → the first
    // constant, DEPOSIT (ArmInteractionPoint.Mode, ArmInteractionPoint.java:197-199).
    const mode = (t as Record<string, unknown>).Mode === 'TAKE' ? 'TAKE' : 'DEPOSIT';
    out.push({ pos: [arm.pos[0] + r[0], arm.pos[1] + r[1], arm.pos[2] + r[2]], mode });
  }
  return out;
}

/**
 * Belt segments that are arm TAKE points: an arm takes items off that one segment (BeltPoint → DepotPoint, the
 * segment's item handler), so buildFlowGraph cuts the belt ranges after them and only items reaching the segment count.
 */
export function armBeltTaps(ctx: FlowBuildCtx): Vec3[] {
  const out: Vec3[] = [];
  for (const b of ctx.s.blocks) {
    if (b.id !== ARM) continue;
    for (const pt of readPoints(b)) {
      const pb = ctx.byPos.get(posKey(pt.pos));
      if (pt.mode === 'TAKE' && pb?.id === 'create:belt' && pointRole(ctx, pb) === 'take') out.push(pt.pos);
    }
  }
  return out;
}

/**
 * One `arm` node per mechanical arm; TAKE point → arm (through `takeFrom`, so a depot under a press hands over the
 * pressed items and one under a deployer/spout makes the arm "fed by" that block) and arm → DEPOSIT point.
 * Capacity armCapacity(rpm) (rates.ts); split by SelectionMode (ArmBlockEntity.searchForDestination :289-326): only
 * FORCED_ROUND_ROBIN looks at just the next output and waits for it → fixed; ROUND_ROBIN scans on past outputs that
 * refuse the item and PREFER_FIRST always starts at 0 → overflow.
 */
export function addArmEdges(ctx: FlowBuildCtx): void {
  for (const b of ctx.s.blocks) {
    if (b.id !== ARM) continue;
    const scroll = b.nbt?.ScrollValue;
    const modeKnown = typeof scroll === 'number' && scroll >= 0 && scroll < ARM_MODES.length;
    const mode = ARM_MODES[modeKnown ? (scroll as number) : 0];
    const rpm = ctx.rpm.get(posKey(b.pos)) ?? 0;
    const stop = stopReason(ctx, b.pos);
    // redstoneLocked is saved as "Powered" (ArmBlockEntity.java:522); a locked arm never searches (:252-253).
    const locked = b.nbt?.Powered === 1 || b.nbt?.Powered === true;
    let capacity = armCapacity(rpm);
    let reason: string | undefined;
    if (locked) { capacity = 0; reason = 'powered (paused)'; }
    else if (stop) { capacity = 0; reason = stop; }
    else if (rpm === 0) { capacity = 0; reason = 'not moving'; }
    const source: CapSource = modeKnown && !networkAssumed(ctx, b.pos) ? 'file' : 'assumed';
    const arm = addNode(ctx, {
      kind: 'arm', blockId: ARM, blocks: [b.pos], capacity, source, split: mode === 'FORCED_ROUND_ROBIN' ? 'fixed' : 'overflow',
      ...(reason ? { reason } : {}),
    });

    for (const pt of readPoints(b)) {
      const t = targetAt(ctx, pt.pos);
      if (t.t === 'outside') {
        if (pt.mode === 'TAKE') addEdge(ctx, outsideNode(ctx, pt.pos, 'entry', ENTERS), arm);
        else addEdge(ctx, arm, outsideNode(ctx, pt.pos, 'exit', LEAVES));
        continue;
      }
      const pb = ctx.byPos.get(posKey(pt.pos));
      if (!pb) continue;
      const role = pointRole(ctx, pb);
      if (!role || (pt.mode === 'TAKE' && role === 'deposit')) continue;
      if (t.t === 'node') {
        // a belt TAKE point resolves to the belt range ending at that segment (armBeltTaps)
        if (pt.mode === 'TAKE') takeFrom(ctx, t.node, arm);
        else addEdge(ctx, arm, t.node);
      } else if (t.t === 'not_followed' || t.t === 'other') {
        // not-followed blocks and valid points v3a does not model (crafter, blaze burner, composter, …)
        if (pt.mode === 'TAKE') ctx.feeds.push({ node: arm, pos: pt.pos, id: t.id });
        else ctx.continues.push({ node: arm, pos: pt.pos, id: t.id });
      }
    }
  }
}
