# Golden fixtures (Phase 2, slice S0)

Recorded from the single-file studio `v3.7-single/index.html` (originally root `index.html` at S0 before the S8 swap) through its `?debug` hook by [`scripts/golden.mjs`](../../../scripts/golden.mjs). `scripts/golden.mjs` opens `v3.7-single/?debug&golden` while retaining `"source": "index.html v3.7"` in fixture metadata for byte-identical `--check` parity. Every modular TypeScript subsystem must reproduce these values (see `docs/PHASE2_PLAN.md`).

## Files

| File | Contents |
| :--- | :--- |
| `defaults.json` | `captureSettings()` at load: the baseline every case restores. |
| `anatomy.json` | Rest pose (`restPos`) for part ∈ {torso, arm, leg, head, glutes} × gender ∈ {0, 0.5, 1} × age ∈ {26, 75}, other settings default. Per config: every-7th-vertex samples and the full-buffer SHA-256. `full` holds the complete rest pose (base64 Float32) for torso g0.5 a26, torso g1 a75 and head g0.5 a26. |
| `physics.json` | Soft-body trajectories from the settled rest state: `idle` (120 steps, dt 1/60), `pulse` (`applyBiomechPulse` then 120 steps), `poke` (synthetic poke then 120 steps), `poke-extreme` (poke with stiffness 6, force 2, radius 0.55), `poke-dt25` (poke then 50 steps at dt 1/25). Each case stores its settings, the every-7th-vertex positions at the end, and the full-buffer SHA-256. Poke cases also store the selected vertex count, the centre and the mirror error of the poked buffer. |
| `fluids.json` | Sweat, secretion 0.6, wetness 0.5, `updateFluidAppearance()`, then 240 steps of `stepSoftBodyPhysics(1/60); updateBioFluids(1/60)`. Stores each active droplet `{u, v, vu, vv, mass, detached}` and the wet-trail canvas: SHA-256 of the red channel and the count of painted texels. |
| `io/default.obj.json`, `io/default.mtl`, `io/default.json` | `buildOBJ({deformed:false, normals:true, droplets:false, baseName:'golden'})` summarised as `io/default.obj.json`, plus `buildMTL()` and `captureSettings()` (2-space JSON) stored in full, at the default settings. |
| `io/profile.obj.json`, `io/profile.mtl`, `io/profile.json` | The same exports for a non-default profile applied through `applySettings`: part arm, gender 1, chestVolume 1.4, muscle 0.8, age 60, fluid oil with wetness 0.4. |

### OBJ summaries (`*.obj.json`)

The full OBJ text (about 1.3 MB each) is not stored. Each summary holds:

- `sha256`: hex SHA-256 of the UTF-8 bytes of the full OBJ text.
- `byteLength`: length of those bytes.
- `lineCount`: lines after splitting on `\n`, with the trailing empty line dropped.
- `counts`: number of lines starting with `v `, `vn `, `vt `, `f `, `o `, `g `, `usemtl `.
- `head`: the first 60 lines, verbatim.

A byte change anywhere in the OBJ changes `sha256`, so `--check` still catches it. Parity work must compare
the full output against the hash, and the head lines give a readable diff for the first records.

## Sampling, rounding and encoding

- **Vertex sampling:** every 7th vertex by flat index (`0, 7, 14, …`). A sample is `x, y, z` of that vertex, so
  the `samples` and `positions` arrays are flat. `vertexCount` is 7905 (93 × 85).
- **Rounding:** every recorded float is `Number(x.toPrecision(7))`. Hashes are taken over the full unrounded
  `Float32Array` bytes.
- **Hashes:** SHA-256 (hex) of the raw bytes of the whole buffer (`restPos`, `positions`), or of the red channel
  for the trail canvas.
- **Base64:** `full[].restPosF32LE` is the unrounded little-endian Float32 bytes of `restPos`, base64 encoded.
- **Layout:** JSON files are written by the script with one top-level key per line, and arrays of objects with one
  element per line, so diffs stay readable. `io/*` files are the app's own strings.

## Determinism

- **Seed:** `0xB10F` through mulberry32, installed as `Math.random` in an init script before the page runs.
- **Per-case reseed:** `window.__goldenReseed()` restarts the generator before each case, so results do not
  depend on other cases.
- **Stubbed loop:** under `?golden`, `requestAnimationFrame` is a no-op. The app's animate loop therefore never
  runs, and only the explicit steps advance the simulation.
- **Isolation:** each physics case, and the fluid and I/O recordings, run in a fresh page load. Hidden solver state
  (interaction peaks) cannot leak between them.
- **Viewport:** 1400 × 900, Chromium with SwiftShader.
- `performance.now` and `Date.now` are not stubbed. Neither feeds simulation state; the audio cooldown is the only
  `performance.now` consumer and it is not read by any recorded value.

## Poke definition

The poke picks the anterior-most vertex of the settled torso (largest `z`). It selects every vertex within 0.08 m of
the point `(0, y, z)` of that vertex, and subtracts 0.04 from each selected vertex's `z` in the live positions. The
selection is mirror-symmetric about `x = 0`, and the script fails if the mirror error exceeds 1e-5.

## Known properties

- `anatomy.json` has 29 distinct hashes across 30 configs. Torso gender 1 is identical at ages 26 and 75. The age
  terms that move geometry are breast and limb terms, and the male torso has no breast, so this is expected.
- `fluids.json` compares all 132 droplet states and metadata bit-exact while allowing ≤ 2% `paintedPixels` variance on
  the 2D `<canvas>` `trail` summary across Chromium/Skia versions (`v3.7-single/index.html` uses Skia `ctx.stroke()` / `ctx.fillRect()`).

## Regenerating

```
npm run build
node scripts/golden.mjs          # regenerate (about 30 s)
node scripts/golden.mjs --check  # regenerate to a temp dir, compare fixtures (≤ 2% Skia canvas variance on fluids.json trail), exit 1 on difference
```

## Change policy

Fixtures change only through slice S0 or an explicit "update golden" PR. Any change to an output is a behaviour
change and needs its own review. Slices must never regenerate fixtures to make their own tests pass.
