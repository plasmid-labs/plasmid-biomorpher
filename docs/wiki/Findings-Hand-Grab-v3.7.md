# Findings: Hand-Grab Audit and `v3.7-grab`

An audit of `v3.6-grab` found that its main claims did not hold when measured from outside the solver. This page records the evidence, what [`singles/v3.7-hand-grab/`](../../singles/v3.7-hand-grab/index.html) changes, and how the main studio uses it. Theory: [XPBD soft-body grabbing §6](Theory-XPBD-Soft-Body-Grabbing.md#6-the-v37-grab-model).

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

- **Forcing the hand still pierced the skin.** The first checks used steady grips. A user who jerked the preview around saw fingers go through, and a randomized stress test reproduced it: up to 22 mm on soft tissue, mostly at the low substep count that slow devices use. Three causes: contact did not always converge, the wrist could turn fast enough to swing fingers across a limb, and a finger could cross the middle of a stretched triangle unseen. Now every tick is checked and undone if it ends inside ([theory §6.2](Theory-XPBD-Soft-Body-Grabbing.md#62-contact-that-cannot-be-crossed)). The same stress test (arm and leg, four poses, two stiffnesses, two substep counts) stays at or below 0.05 mm.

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
- `tests/physics/handGrab.test.ts` and `npm run smoke -- v3.7-hand v3.7-hand-touch`: the Hand tool of the main studio.
- The **Test** button overloads, twists, shears and releases the hand, then reports the measured penetration and residual.

## The Hand tool in the main studio

The main studio has a **Hand** tool next to Poke, Grab and Pressure. Grab stays the default and is unchanged. `/?tool=hand` opens the studio with the arm and the hand ready.

| Part | Where |
| :--- | :--- |
| Solver | `src/physics/handGrab/solver.ts`, a typed copy of `createGrabSolver`. A test checks that both give bit-identical results |
| Coupling to the body mesh | `src/physics/handGrab/skinPatch.ts` ([theory §6.6](Theory-XPBD-Soft-Body-Grabbing.md#66-coupling-to-the-main-studio-mesh)) |
| Gestures and hand state | `src/physics/handGrab/handTool.ts`, fed by `src/physics/interaction.ts` |
| Glove and controls | `src/rendering/handRig.ts`, `src/ui/handPanel.ts` |

**Does it stay non-penetrating on the finer mesh?** Yes, on the cases tested. The solver runs on a 42 × 46 grid and the studio draws 84 × 92. The test measures the *drawn* mesh with the same independent metric, for arm and leg, four poses, about three times the normal strength (Force 2.0), and thin, muscular and heavy limbs: under 0.05 mm, with no capsule axis through the skin.

Two simpler transfers were tried and rejected. Interpolating the displacement and pushing vertices out of the fingers left 0.2–0.3 mm, because straight edges between clear vertices still cut a finger. A larger gap did not fix it.

**Limits**

- It works on the arm and leg only. Choosing Hand on another part shows the arm; choosing another part while using Hand returns to Grab. Both are announced.
- Touch Contact Radius does nothing for the hand, and the slider says so.
- Next to the fingers the skin is drawn on the solver grid, which flattens the finest curvature by less than 0.6 mm (more on the rounded ends of a limb).
- Under extreme pulls, soft skin can still fold onto itself, because there is no skin self-collision. If the hand is forced where the skin cannot follow, it slips off and closes again.
- The per-tick check adds about 25 % to the physics cost, which is 11–18 ms per step on a slow cloud CPU depending on load. **It has not been tried on a real phone.**
- On phones the grip and twist sliders are hidden, since pinch and rotation do the same, and the tool buttons lose their icons to fit five.

## Related

- [Previous review of v3.6-grab](Findings-XPBD-Hand-Grab-Review.md)
- [Guardrails](Findings-Guardrails.md)
