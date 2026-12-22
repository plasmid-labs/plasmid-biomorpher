# Findings: Hand-Grab Audit and `v3.7-grab`

An audit of `v3.6-grab` found that its main claims did not hold when measured from outside the solver. This page records the evidence, what [`singles/v3.7-hand-grab/`](../../singles/v3.7-hand-grab/index.html) changes, and how it could join the main studio. Theory: [XPBD soft-body grabbing §6](Theory-XPBD-Soft-Body-Grabbing.md#6-the-v37-grab-model).

## Results

| Check | `v3.6-grab` | `v3.7-grab` |
| :--- | :---: | :---: |
| Deepest penetration, 5 body parts × 4 poses | 11.4–21.1 mm | 0.00 mm |
| Capsule axes that pierce the skin | up to 6 of 17 | 0 of 21 |
| Force change across display rates | 33.5 / 41.1 / 43.4 N at 30 / 60 / 144 fps | none at 24 / 60 / 144 fps |
| Force change across substeps | 27 % (4 → 12) | 3–8 % (6 → 20) |
| Friction torque at small twist | 0 at 0.4°, 26.6 N·cm at 0.6° | continuous from 0° |
| Hand reaction | none (kinematic) | nine degrees of freedom, force-limited |

- Penetration is measured by a separate geometric test (capsule axis against every triangle) that shares no code with the solver. A control test confirms that it does detect a hand placed inside the body.
- The v3.7 matrix was run at 60 × 54 with a 1.5 N·m finger torque, and is repeated in the test suite at 48 × 42 with four poses.
- Physics cost was about 6–15 ms per frame on a slow cloud CPU in most cases, and up to 24 ms for a full palm press. **It has not been measured on a real phone.**

## What was wrong in `v3.6-grab`

| # | Defect | Evidence |
| :--- | :--- | :--- |
| **HG7-1** | Fingers go through the skin | Only vertices are tested, but they are farther apart than a fingertip radius; contact resolves about 15 % per substep; the bone envelope then pushes skin back into the hand |
| **HG7-2** | The "0.0000 N·cm at 0°" result is hard-coded | `isTwistStationaryZero ? 0.0` for a twist under 0.5°, so the unit and smoke tests checked a constant |
| **HG7-3** | Substep "invariance" was a wide tolerance | The test accepted a ratio of 1.35 and the measured one was 1.33 |
| **HG7-4** | Results depend on the display rate | Substep length follows the frame time |
| **HG7-5** | Forces are not calibrated | `FORCE_CALIB_SCALE = 0.00365` has no derivation; "1.0 G" acts as about 0.005 g |
| **HG7-6** | Millimetre readings are 2.94 times too large | Scene units × 1000, without the 0.34 m/unit scale |
| **HG7-7** | The visible palm and wrist do not collide | Two palm capsules leave a gap; the wrist has none |
| **HG7-8** | The hand digs in while the pointer stands still | Pointer rays hit the *deformed* mesh, so each dent moves the target deeper |
| **HG7-9** | Touch control is incomplete | No squeeze or twist by touch, lifting the finger does not release, and the camera jumps when going from two fingers to one |
| **HG7-10** | Mobile layout | Panels overlap, the dock overflows and page zoom is disabled |
| **HG7-11** | One slip rule only satisfied a test | `|twist| > 25 && mu < 0.35 && ratio > 0.85` |
| **HG7-12** | Docs described features the shader does not have | It has no Voronoi pores, and the specular term is GGX, not Beckmann |

The theory page also had wrong formulas and unsupported citations. They are corrected in place there and in [Sources](Sources.md#36-soft-body-grabbing-xpbd-contact--pressure-representation-example-2).

## Bugs found while building v3.7

- **Grip force doubled between 6 and 20 substeps.** The fully implicit servo damper resisted motion that contact was about to cancel, and a speed limit cut the actuator impulse. Fixed in `driveHand`.
- **False slip in a steady grip.** Alternating the Gauss–Seidel sweep direction made the skin chatter. A fixed colour order removed it.
- **A finger could stay hooked under the rib cage after release.** The hand now keeps retreating while it touches, and is lifted out after 1.5 s.

## Controls

| Action | Mouse and keyboard | Touch |
| :--- | :--- | :--- |
| Grab and pull | Drag on the body | One finger on the body |
| Squeeze | Wheel while grabbing, Space | Second finger: pinch |
| Twist | Q / E | Second finger: rotate |
| Press deeper / less | W / S | Slider |
| Release | Lift the button, Esc | Lift the finger |
| Keep the grip | H or **Hold** | **Hold** |
| Orbit | Drag empty space, right-drag, arrows | Drag empty space, two fingers |

Hold stays on until it is switched off. Moving a hand slider also latches the grip.

## Verification

- `tests/singles/handGrabV37.*.test.ts`: penetration matrix, abuse and recovery, frame rate, substeps, force limit, torque continuity, friction, pointer flows and exports.
- `npm run smoke -- v3.7-hand-grab v3.7-hand-grab-touch`: real mouse and multi-touch input in Chromium (desktop and emulated iPhone 13), plus overlap checks in several window sizes.
- The **Test** button overloads, twists, shears and releases the hand, then reports the measured penetration and residual.

## Plan to add it to the main studio

Not started. The current Grab tool would stay the default, and "Hand" would be a new interaction mode next to it.

| Step | Work | Done when |
| :--- | :--- | :--- |
| 1 | Move `createGrabSolver` and `jointEuler` to `src/physics/handGrab/` as typed modules | The existing solver and contact tests pass against the module |
| 2 | Adapter from the main body mesh to a grab patch | See the open question below |
| 3 | Hand rig in `src/rendering/`, pointer gestures in `src/physics/interaction.ts` | Pointer tests ported; the other tools behave as before |
| 4 | "Hand" mode, sliders and telemetry in the UI | `studioMarkup` test updated on purpose |
| 5 | Interaction with fluids, trails and exports | Droplets follow the grabbed skin |

**Open question for step 2.** The main mesh is several times denser than the grab grid, so running this solver on all of it would not fit a frame. The likely solution is to simulate a coarse local patch and transfer its displacement to the render mesh. Non-penetration would then have to be proven again on the fine mesh.

## Related

- [Previous review of v3.6-grab](Findings-XPBD-Hand-Grab-Review.md)
- [Guardrails](Findings-Guardrails.md)
