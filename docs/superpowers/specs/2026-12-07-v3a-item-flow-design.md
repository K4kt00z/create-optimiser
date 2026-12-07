# Create Optimiser v3a — Item Flow Analysis: Design

## Intent

v1 measures each machine alone; v2 changes blocks in place. v3 aims to make builds smaller
and add machines at bottlenecks, and both need to know how items move through a build.
v3a is that foundation, and is useful by itself: it follows items along belts, funnels,
chutes, arms and machines, and tells the player the most each line can produce per minute
and which block holds it back — the real bottleneck of the line, not just the slowest
machine.

Same principles as v1/v2: in the browser, the file never leaves the player's computer, every
number says where it comes from, and nothing confident that could be wrong. v3a only
analyses; it changes nothing in the file.

## Decisions made with the user (2026-12-07)

- v3 is split into three steps in this order: **(a) item flow analysis**, (b) adding machines
  at the bottleneck, (c) compacting builds. This document covers (a) only.
- **Capacity model, not item tracking.** v3a computes the maximum items per minute each
  path can carry, regardless of what the items are. Following actual items/recipes end to
  end (with byproducts and sorting) is a later extension.
- **No recipe table in v3a (user, after builder check).** Processing uses v1's standard
  recipe times and assumes 1 item in → 1 item out per operation, both labelled "assumed".
  "From the file" applies only to stored settings: filters, tunnel and arm modes, funnel
  amounts, speeds. Recipes (real times and output counts) are a later step.
- **Unknown stack size: assume full stacks, report "at most" (user, after builder check).**
  Funnels, arms, belts and chutes move full stacks (64) unless the file says otherwise
  (brass funnel amount, filter item); every line's headline is phrased "at most N
  items/min". A transfer block is named as a limit only if it limits even with full
  stacks.
- **Scope of blocks** (below), with **mechanical arms included**.

## Goals

1. Build an item-flow graph from the schematic: which blocks pass items to which, and in
   which direction.
2. Split it into **lines**: connected item paths from where items enter the build to where
   they leave or are stored.
3. For each line: maximum throughput (items/min) under unlimited supply at its entry
   points, the limiting block, and the other limits along the way, each with its source
   ("from the file" / "assumed" / Create default config).
4. Show it in a new **Item flow** tab and as coloured paths in the 3D view; clicking a line
   highlights its blocks, clicking a block shows its item rate.
5. Mark every place a line enters a block v3a doesn't follow, so lines never silently stop.

## Non-goals (v3a)

- Changing the schematic (that's v3b/v3c).
- Recipe identity end to end, byproducts, item sorting by type, fluids.
- Packagers / stock network / frogports / redstone requesters, chain conveyors, weighted
  ejectors, deployers, trains, moving contraptions, item drains/spouts (fluid side),
  smart observers/threshold switches and other redstone timing.
- Redstone-controlled behaviour (powered funnels/arms/belts are reported as "assumed
  running" or "stopped" by their stored state, not simulated).

## Anti-goals

- A throughput that's higher than the line can really do because a block was ignored.
- Silently ending a line at a block v3a doesn't understand.
- A number without a stated source.

## Blocks covered

| Block | Role | Capacity basis |
|---|---|---|
| Belts (incl. sloped, casings) | path | items/min from belt speed (from RPM, v1) and item spacing on belts (Create's belt transport rules) |
| Depots | path / processing spot | as the machine above or the arm/funnel feeding it |
| Andesite & brass funnels | transfer | Create's funnel transfer delay (default config) and stack size; brass filter/amount from NBT |
| Andesite & brass tunnels | path / split | brass tunnel distribution mode from NBT; capacity = belt |
| Chutes & smart chutes | path | item motion from fans/gravity; smart chute filter from NBT |
| Encased fans (as chute drivers) | modifier | speed from RPM |
| Mechanical arms | transfer | cycle time from RPM (`ArmBlockEntity`: progress += min(256,|rpm|)/1024 per tick, per move), interaction points from NBT (`InteractionPoints`, positions relative to the arm), point modes take/deposit |
| Basins (+ mixer / press compacting, blaze burner heat) | processing | v1 mixer/press rates |
| Press over belt/depot, millstone, crushing wheels, saw | processing | v1 rates (standard recipe times, assumed) |
| Chests, barrels, item vaults | endpoints | unlimited supply when an entry, unlimited storage when an exit |

Not followed (shown as "not followed" where a line reaches them): everything in Non-goals,
plus any unknown/addon block that a belt/funnel/arm/chute points into.

All rates come from Create 6.0.10 source and its default config, as in v1; each formula in
the data/engine cites the Java file it came from.

## Model

- **Item graph**: nodes are item-handling blocks (a belt segment run counts as one path
  node per belt group, with entry/exit points along it); directed edges mean "items can
  move from A to B", derived from block facing, belt direction (from RPM sign), funnel
  direction, chute direction, tunnel faces, and arm interaction points.
- **Entries**: chests/vaults/barrels with an outgoing funnel or arm; belts/chutes/funnels
  that open to the outside of the structure. Treated as unlimited supply.
- **Lines fed only by blocks v3a doesn't follow (builder's call)** — drills, harvesters,
  deployers, vanilla hoppers/droppers, ejectors landing on a belt, hand-fed belt starts:
  no unlimited supply; the line shows "at most N/min if fed fully" and is marked partial at
  its start ("fed by <block> at x,y,z, not followed"). Vanilla hoppers and droppers are not
  followed in v3a.
- **Exits**: storage blocks receiving items; paths that leave the structure.
- **Storage in the middle (builder's call):** a chest/barrel/vault that both receives and is
  emptied splits the path into two lines; the later line is limited by what the earlier
  one delivers into it ("fed from chest at x,y,z, which receives at most N/min from
  Line 1"), so storage never hides the real bottleneck.
- **Lines**: weakly connected components of the item graph after storage splits (merges and
  splits stay in one line).
- **Throughput**: maximum items/min from entries to exits with node capacities;
  processing nodes have capacity = v1 rate × 1 item per op (assumed). Items count the same
  in and out (assumed), so a line's number is in items entering the line.
- **Splits follow Create's rules (builder's call):** where the game divides items in fixed
  shares (andesite tunnels: even split; brass tunnel "split"/"round robin"/"synchronize"
  modes; arm "round robin"/"forced round robin"), each branch gets its share and the line is
  limited by the slowest share; where the game sends items wherever there's room (brass
  tunnel "prefer nearest", arm "prefer first", a funnel pulling off a belt's side), surplus
  overflows. Modes come from NBT; missing → Create's default mode (labelled assumed).
- **Limiting group (builder's call):** the bottleneck is the set of blocks on the tightest
  cut, reported as a group with combined capacity ("limited by 2 presses at …, together at
  most 77/min"). "Other limits" lists the next-tightest cuts (up to 3).
- **Not followed**: a node whose outgoing edge points into an unsupported block gets an
  edge to a "not followed" sink with unknown capacity; the line's result is labelled
  "partial — continues into <block> at x,y,z".

## UI

New **Item flow** tab (after Machines):

```
Item flow
Line 1   chest 0,1,0 → belt → press 4,1,2 → belt → funnel → vault 9,1,2
         At most ≈38.7 items/min — limited by press at 4, 1, 2 (assumed 1 item per press)
         Other limits: belt 240/min · funnel 60/min (default funnel speed)
Line 2   (partial) … continues into a weighted ejector at 3, 2, 5 (not followed)
```

- 3D: in network/status modes add a "By item flow" mode: each line a colour, arrows along
  belts, limiting block outlined.
- Clicking a block shows its item rate in the selection panel (alongside v1's RPM/stress).
- Numbers use v1 formatting and markers ("≈", "assumed", "from the file").

## Constraints

- Builds on the v1/v2 engine unchanged in behaviour; existing tests keep passing.
- Same performance bar as v1: a 200k-block build with ~2,000 logistics blocks analysed in
  well under 2 s.
- Texture/asset rules as v1.

## Approaches considered

1. **Capacity graph with max-flow plus fixed-share splits (chosen).** Deterministic, explainable ("limited by …"),
   fast, and directly reusable by v3b to find where an extra machine helps.
2. **Tick-by-tick simulation of items** — closest to the game, but slow on large builds,
   needs far more of Create's behaviour to be exact, and its results are harder to explain.
3. **Per-path minimum only (no max-flow)** — simpler but wrong for lines that split and
   merge.

The user handed the "how" to the builder; approach 1 is the builder's call.

## Testing

- Fixture builds generated in tests (like v1/v2): straight belt line with press; belt with
  funnel into vault; chute with fan; arm moving between depot and belt; brass tunnel split
  into two presses; line ending at an unsupported block; line leaving the structure.
- Each capacity formula unit-tested against values worked out from Create's source.
- End-to-end: load fixture, Item flow tab shows the expected limit and limiting block.

## Left to the builder

- Exact graph data structures, max-flow algorithm (Edmonds–Karp or Dinic is fine at this
  size), belt item-spacing formula details (from Create source), tunnel/funnel edge rules.
- Visual styling of the tab and 3D mode.
