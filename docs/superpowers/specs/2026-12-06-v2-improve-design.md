# Create Optimiser v2 — In-Place Improvements: Design

## Intent

v1 tells a Create player what their build does. v2 tells them what they could change, shows
the effect of each change before they commit to it, and gives them back their own schematic
with the changes they picked. Same audience and principles as v1: free, open source,
in-browser, the file never leaves the player's computer, and no confident number that
could be wrong.

## Decisions made with the user

- **Scope: in-place changes only.** v2 never moves a block. It may swap a block for another
  with the same footprint, change a block's setting, remove a block, or trim empty space
  around the build. Moving blocks (compacting, adding a second machine at the bottleneck)
  is out of scope (a possible v3).
- **Presentation: show every safe suggestion at once.** No goal picker. Each suggestion
  states its effect; the player ticks the ones they want and downloads the result.
- **Approach (builder's picks, accepted by the user):** rule-based suggestion checks, each
  verified with the v1 engine; the output file is the player's original file with only
  the chosen edits applied.

## Goals

1. After analysis, an **Improve** tab lists suggestions, each with: what changes, where,
   why, and its measured effect (before → after numbers from re-running v1 analysis).
2. The player selects any subset; the page shows the combined before → after and whether
   the combination is safe.
3. The player downloads `<original name>-improved.nbt`, which is their original file with
   only the selected edits applied. Re-loading it in the app reproduces the "after" numbers.

## Non-goals

- Moving or adding blocks; compaction; layout changes.
- Whole-line throughput / item flow (still v1's per-machine model).
- Raw-material cost accounting (items per recipe). Savings are reported as block swaps and
  block counts.
- Changing world-dependent sources (water flow, boiler heat, sails).
- Addon blocks (left untouched).

## Anti-goals

- A suggestion whose stated effect is not what the re-analysis shows.
- A download that silently differs from the original beyond the selected edits (lost
  entities, lost addon block data, reordered or changed unrelated NBT).
- Suggesting a change that newly overstresses a network, exceeds 256 RPM, creates a
  conflict, or disconnects a machine from its power.
- A change that silently alters behaviour the tool doesn't model (e.g. reversing a fan or a
  belt). When in doubt, don't suggest it.

## Constraints

- Builds on v1's engine and UI unchanged in behaviour; v1's 149 unit and 11 e2e tests keep
  passing.
- Create 6.0.10 rules, as in v1.
- All work in the browser, no backend; fast enough to suggest for a 200k-block build within
  a few seconds (each suggestion is verified by a full re-analysis; v1 analysis of 200k
  blocks takes ~60 ms).

## Suggestion checks (v2 set)

Each check proposes zero or more suggestions. A suggestion is a list of **edits**
(`set block` / `remove block` / `set block-entity value` / `trim bounds`) plus a category
and a plain-language explanation. Every suggestion is applied to a copy, re-analysed, and
kept only if it passes the safety rules below. Its displayed effect comes from that
re-analysis.

1. **Raise speed within the stress budget (speed controller).** For each rotation speed
   controller whose stress pool has headroom, set its target to the highest integer RPM
   (sign preserved) at which the pool is not overstressed and no block exceeds 256 RPM.
   Because stress used grows linearly with RPM on the cog side, compute the bound directly,
   then confirm by re-analysis. Effect: rpm and ops/min of affected machines, stress
   before → after.
2. **Raise speed (creative motor).** Same for a creative motor's speed setting (its own
   capacity scales with its speed, so the 256 RPM limit downstream is usually the bound).
   Labelled "creative-only".
3. **Fix an overstressed network.** For an overstressed pool that contains a speed
   controller (or creative motor), lower its target to the highest value that makes the
   pool fit. Effect: "network runs again", with new rates. If no setting fixes it, no
   suggestion (the Overview already reports the overstress).
4. **Cheaper casing.** Replace `create:brass_encased_shaft` → `create:andesite_encased_shaft`,
   `create:brass_encased_cogwheel` → `create:andesite_encased_cogwheel`,
   `create:brass_encased_large_cogwheel` → `create:andesite_encased_large_cogwheel`,
   keeping all block-state properties. Kinetic behaviour is identical. One grouped
   suggestion per block type ("Swap 12 brass-encased shafts for andesite-encased").
5. **Gearbox used as a straight shaft.** A gearbox with exactly two connected faces,
   opposite each other, can become a `create:shaft` (or andesite-encased shaft, to keep
   the look of a casing; builder picks one and says which) along that axis. Create reverses rotation
   through a gearbox, so the downstream side flips direction. Only suggest when every block
   whose direction flips is direction-insensitive: shafts, cogwheels, encased variants,
   gearboxes, chain drives, speedometer/stressometer, mechanical press, mixer, millstone,
   mechanical drill, deployer. Anything else downstream (belts, fans, saws, crushing
   wheels, bearings, pistons, pumps, arms, unknown/unsupported) → no suggestion.
6. **Unused parts.** Transmission blocks (shafts, cogs, encased variants, gearboxes, chain
   drives) that lead nowhere: a dead-end branch containing no source and no consumer, or a
   whole network with no source and no consumer. One suggestion per branch/network, noting
   "may be decorative or structural".
7. **Trim empty space.** If whole outer layers of the bounding box contain no blocks (air
   only, structure voids count as air) and no entities, shrink `size` and shift all block
   and entity positions by the same offset. Note to the player that the placement anchor
   moves by that offset.

## Safety rules (every suggestion, and the combined selection)

After applying the edits and re-analysing, the result must not:
- overstress any network that wasn't overstressed (check 3 is allowed to fix one),
- add any over-256-RPM block or any conflict,
- give any machine that had a modelled rate a lower rate or a stop, unless the suggestion
  says so (check 3 lowers speed on purpose),
- change any network's set of machines (no machine disconnected),
- change the direction of any direction-sensitive block (see check 5),
- change any block not named in the suggestion's edits.

Suggestions that fail are dropped silently from the list but counted in a small
"N candidate changes were rejected as unsafe" line (with reasons available on expand), so
behaviour is transparent.

**Combining.** Suggestions can interact (two speed raises in one stress pool; a trim after
a removal). The combined selection is applied in a fixed order (removals, swaps, settings,
trim last), re-analysed, and checked against the same rules. If it fails, the page says
which rule and which suggestions are involved, and the download button is disabled until
the selection changes. Speed suggestions for the same pool are mutually exclusive in the
UI (selecting one deselects the other).

## The edited file

- New engine module that reads the file a second time and keeps nbtify's original data
  tree (alongside v1's simplified view, which stays as it is). Each simplified block keeps
  a link to its entry in the original tree.
- Edits are applied to a copy of the original tree:
  - set block: reuse or append a palette entry, point the block's `state` at it, keep or
    drop its `nbt` as the edit says;
  - remove block: delete the block entry (palette left as is);
  - set block-entity value: change the one tag, keeping its NBT type (e.g. `ScrollValue`
    stays an Int);
  - trim: change `size`, shift each block `pos`, each entity `pos` and `blockPos`; belt
    `Controller` values are absolute and stay unchanged (v1 derives the offset from them).
- Written with nbtify, gzipped, with the same root name and `DataVersion`. Tags v2 doesn't
  touch are written back unchanged.
- Round-trip guarantee: writing the original tree with no edits produces a file that
  parses to the same tree (test).

## UI

New **Improve** tab next to Assumptions:

```
Improve                                         [ Download improved .nbt ]
Selected: 3 changes · Press ≈9.9 → ≈19.8/min · Network 0 stress 12% → 49% · OK

 [x] Speed   Raise speed controller at 4,1,2 from 32 to 64 RPM
             Press ≈9.9 → ≈19.8/min, Mixer ≈10.3 → ≈13.6/min, stress 12% → 49%
 [x] Cost    Swap 6 brass-encased shafts for andesite-encased (same behaviour)
 [ ] Cost    Replace gearbox at 3,0,5 with a shaft (only passes rotation straight through)
 [x] Size    Trim 2 empty layers (14×6×9 → 12×5×9); placement point moves by 1,1,0
 [ ] Tidy    Remove 4 unused shafts at 7,0,1–7,0,4 (may be decorative)

 2 candidate changes were rejected as unsafe  ▸
```

- Clicking a suggestion highlights its blocks in the 3D view (reusing v1 selection).
- Effects use v1 formatting and keep the "assumed" and "≈" markers where they apply.
- When nothing is suggested: "No in-place improvements found for this build." plus one
  line on why speed changes need a speed controller or creative motor.
- Suggestions recompute when the player edits Assumptions.

## Testing

- Unit tests per check with in-memory fixtures (positive and negative cases, especially
  check 5's direction rule and check 6's "has a consumer somewhere" rule).
- Safety-rule tests: each rule has a fixture whose naive edit would break it and must be
  rejected.
- Writer tests: no-edit round trip; each edit type; entities and an unknown addon block's
  NBT survive unchanged; trimmed file re-analyses with identical networks/rates.
- End-to-end: load fixture, select suggestions, download, re-load the downloaded file,
  see the "after" numbers.
- New fixtures added alongside v1's: speed-controller build with headroom; brass casings;
  straight-through gearbox (safe and unsafe variants); dangling shafts; padded build with
  an entity.

## Left to the builder

- Exact module/file layout under `src/engine/improve/` and the edit/suggestion types.
- Whether check 5 replaces with a plain or andesite-encased shaft (state which in the UI).
- Visual styling of the Improve tab.
- Wording of explanations (plain, player-facing; follow the sketch above).
