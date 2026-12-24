// Visible hand for the Hand tool: a gloved rig drawn with exactly the radii and joint function the solver
// collides with, so what is seen is what touches.
import * as THREE from 'three';
import { clamp } from '../core/math';
import { FINGER_SPECS, jointEuler, PALM_SPECS, type GrabSolver } from '../physics/handGrab/solver';

export interface HandRig {
  readonly root: THREE.Group;
  sync(solver: GrabSolver): void;
}

/** Capsule from the origin to (0, len, 0). */
function capsuleGeometry(radius: number, len: number): THREE.LatheGeometry {
  const profile: THREE.Vector2[] = [];
  for (const [base, from] of [[0, -Math.PI / 2], [len, 0]] as const) {
    for (let k = 0; k <= 8; k++) {
      const a = from + (k / 8) * (Math.PI / 2);
      profile.push(new THREE.Vector2(Math.max(radius * Math.cos(a), 0.00001), base + radius * Math.sin(a)));
    }
  }
  return new THREE.LatheGeometry(profile, 20);
}

export function createHandRig(): HandRig {
  const root = new THREE.Group();
  root.name = 'biomorph-hand';
  root.visible = false;
  const gloveColor = new THREE.Color(0x5fb0cc).convertSRGBToLinear();
  const loadColor = new THREE.Color(0x1d4ed8).convertSRGBToLinear();
  const glove = new THREE.MeshStandardMaterial({ color: gloveColor, roughness: 0.55, metalness: 0 });
  const add = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material): THREE.Mesh => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    parent.add(mesh);
    return mesh;
  };

  const up = new THREE.Vector3(0, 1, 0);
  for (const spec of PALM_SPECS) {
    const a = new THREE.Vector3(...spec.a);
    const dir = new THREE.Vector3(...spec.b).sub(a);
    const mesh = add(root, capsuleGeometry(spec.r, dir.length()), glove);
    mesh.position.copy(a);
    mesh.quaternion.setFromUnitVectors(up, dir.normalize());
  }
  // Webbing between the metacarpals: thinner than the capsules, so it never touches first.
  add(root, new THREE.BoxGeometry(0.19, 0.25, 0.056), glove).position.set(0, 0.015, -0.003);
  const cuff = add(root, new THREE.TorusGeometry(0.06, 0.006, 10, 32), new THREE.MeshBasicMaterial({ color: 0x38bdf8 }));
  cuff.rotation.x = Math.PI / 2;
  cuff.position.set(0, -0.3, 0.012);

  const joints: { group: THREE.Group; finger: number; segment: number; pad: THREE.MeshStandardMaterial }[] = [];
  FINGER_SPECS.forEach((spec, finger) => {
    let parent: THREE.Object3D = root;
    for (const segment of [0, 1, 2] as const) {
      const group = new THREE.Group();
      if (segment === 0) group.position.set(...spec.base);
      else group.position.set(0, spec.lengths[segment === 1 ? 0 : 1], 0);
      parent.add(group);
      const pad = glove.clone();
      add(group, capsuleGeometry(spec.radii[segment], spec.lengths[segment]), pad);
      joints.push({ group, finger, segment, pad });
      parent = group;
    }
  });

  const basis = new THREE.Matrix4();
  const angles = [0, 0, 0];
  return {
    root,
    sync(solver): void {
      const { q, basis: b, capLoad } = solver;
      root.position.set(q[0]!, q[1]!, q[2]!);
      basis.set(b[0]!, b[3]!, b[6]!, 0, b[1]!, b[4]!, b[7]!, 0, b[2]!, b[5]!, b[8]!, 0, 0, 0, 0, 1);
      root.quaternion.setFromRotationMatrix(basis);
      joints.forEach(({ group, finger, segment, pad }, k) => {
        jointEuler(FINGER_SPECS[finger]!, segment, q[4 + finger]!, angles);
        group.rotation.set(angles[0]!, angles[1]!, angles[2]!);
        pad.color.copy(gloveColor).lerp(loadColor, clamp(capLoad[PALM_SPECS.length + k]! / 10, 0, 0.85));
      });
    },
  };
}
