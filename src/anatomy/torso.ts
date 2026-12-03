// Parametric torso & pelvis evaluator (index.html §7, L1643–1925).
import { clamp, gaussian, lerp, smoothstep } from '../core/math';
import type { AnatomyEvalContext, AnatomySample } from './evaluator';

interface BreastSideResult {
  dx: number;
  dy: number;
  dz: number;
  imf: number;
  areola: number;
  dome: number;
  comp: number;
  centerY: number;
  vRad: number;
}

interface PecSideResult {
  out: number;
  cut: number;
  mn: number;
}

export function evaluateTorso(ctx: Readonly<AnatomyEvalContext>): AnatomySample {
  const {
    u,
    theta,
    anatomy,
    g,
    fem,
    mus,
    fat,
    girth,
    ageNorm,
    sinT,
    cosT,
    absSinT,
    frontMask,
    backMask,
    capFactor,
  } = ctx;

  let x = 0;
  let y = 0;
  let z = 0;
  let compliance = 0.25;
  let shadeMod = 0.0;
  let areolaMask = 0.0;
  let chestSide: -1 | 0 | 1 = 0;

  const height = 1.48;
  y = (u - 0.5) * height;

  // Natural sagittal spinal S-curve (thoracic kyphosis, lumbar lordosis, sacral sweep)
  const thoracicCurve = -0.028 * gaussian(u - 0.72, 0.17);
  const lumbarLordosis = 0.036 * gaussian(u - 0.41, 0.14);
  const sacralSweep = -0.030 * gaussian(u - 0.16, 0.13);
  const neckPoise = 0.020 * smoothstep(0.86, 0.99, u);
  const spineOffsetZ = thoracicCurve + lumbarLordosis + sacralSweep + neckPoise;

  // Neck-to-shoulder, ribcage, waist & pelvic silhouette
  const neckTaper = lerp(1.0, 0.36 + 0.06 * g, smoothstep(0.84, 0.97, u));
  const shoulderBroad = (0.045 + 0.095 * g + 0.040 * mus) * gaussian(u - 0.81, 0.11);
  const ribcage = (0.032 + 0.022 * g) * gaussian(u - 0.66, 0.16);
  const waistPinch = -(0.098 * fem + 0.044 * g) * (1.0 - 0.52 * fat) * gaussian(u - 0.46, 0.125);
  const hipFlare = (0.118 * fem + 0.022 * g + 0.052 * fat) * gaussian(u - 0.19, 0.145);

  let rx = (0.312 + 0.028 * g + shoulderBroad + ribcage + waistPinch + hipFlare + 0.055 * fat) * neckTaper * girth;
  let rz = (0.208 + 0.026 * g + 0.026 * gaussian(u - 0.68, 0.18) - 0.034 * (1.0 - 0.5 * fat) * gaussian(u - 0.46, 0.13) + (0.038 * fem + 0.028 * fat) * gaussian(u - 0.19, 0.15) + 0.048 * fat) * neckTaper * girth;

  // Subtle elliptical squaring of the thorax and lower pelvis
  const crossSquircle = 1.0 + 0.024 * Math.cos(4 * theta) * smoothstep(0.08, 0.85, u);
  rx *= crossSquircle;
  rz *= crossSquircle;

  x = rx * sinT * capFactor;
  z = (rz * cosT * capFactor) + spineOffsetZ * capFactor;
  const xBase = x;
  const yBase = y;

  // Base soft-tissue compliance across torso
  compliance = 0.22 + 0.32 * fat + 0.14 * ageNorm;

  // -----------------------------------------------------------------
  // ANTERIOR CHEST: FEMININE BREASTS (Bilateral Mirror-Coherent C-inf Teardrop)
  // -----------------------------------------------------------------
  const chestVol = anatomy.chestVolume;
  const spacing = anatomy.breastSpacing; // 0 close -> 1 open
  const ptosis = anatomy.breastPtosis;   // 0 tight/high -> 1 low/drop
  const asym = anatomy.breastAsymmetry || 0.0; // 0.0 = exact symmetry, -/+ = subtle natural L/R balance
  const chestOffsetX = (anatomy.chestOffsetX || 0.0) * girth;
  const xChest = xBase - chestOffsetX;

  if (fem > 0.01 && cosT > -0.15 && u > 0.42 && u < 0.90) {
    const bShape = anatomy.breastShape;
    let shapeUpperFill = 0.0;
    let shapeLowerWeight = 0.0;
    let shapeDivYaw = 0.0;
    let shapeGapMod = 0.0;
    let shapeProjMod = 1.0;

    if (bShape === 'round') {
      shapeUpperFill = 0.32;
      shapeLowerWeight = -0.14;
      shapeDivYaw = -0.04;
      shapeGapMod = -0.012;
      shapeProjMod = 1.06;
    } else if (bShape === 'bell') {
      shapeUpperFill = -0.20;
      shapeLowerWeight = 0.32;
      shapeDivYaw = 0.03;
      shapeGapMod = 0.004;
      shapeProjMod = 1.04;
    } else if (bShape === 'eastwest') {
      shapeUpperFill = -0.04;
      shapeLowerWeight = 0.04;
      shapeDivYaw = 0.16;
      shapeGapMod = 0.024;
      shapeProjMod = 0.96;
    }

    const anteriorWrap = smoothstep(-0.08, 0.38, cosT);

    // Evaluate each breast independently in exact mirror coordinates, then smoothly blend across sternum
    const evalBreastSide = (sideSign: -1 | 1): BreastSideResult => {
      const sideVol = clamp(chestVol * (1.0 + sideSign * asym * 0.42), 0.20, 2.25);
      const sidePtosis = clamp(ptosis + sideSign * asym * 0.24, 0.0, 1.0);
      const volRadial = Math.pow(sideVol, 0.56);
      const hRad = (0.148 + 0.022 * fat) * volRadial * girth;
      const vRad = (0.152 + 0.020 * fat) * volRadial * girth;

      const dropShiftY = -(0.046 * sidePtosis + 0.028 * ageNorm + 0.018 * Math.max(0, sideVol - 1.0) + 0.020 * Math.max(0, shapeLowerWeight));
      const breastCenterY = (0.692 - 0.5) * height + dropShiftY;
      const baseCenterX = (0.136 + (spacing - 0.45) * 0.056 + shapeGapMod) * girth;
      const bxCenter = sideSign * baseCenterX;

      const dx = xChest - bxCenter;
      const dy = yBase - breastCenterY;

      const vNormRaw = dy / vRad;
      const tLower = 0.5 - 0.5 * Math.tanh(vNormRaw * 1.65);

      const supScale = lerp(1.36, 1.06, clamp(0.45 + shapeUpperFill - 0.35 * sidePtosis, 0, 1));
      const infScale = lerp(0.84, 1.06, clamp(sidePtosis + 0.35 * shapeLowerWeight, 0, 1));
      const effVRad = vRad * lerp(supScale, infScale, tLower);

      const nx = dx / hRad;
      const ny = dy / effVRad;
      const r2 = nx * nx + ny * ny;

      if (r2 >= 2.65 || frontMask <= 0.01) {
        return { dx: 0, dy: 0, dz: 0, imf: 0, areola: 0, dome: 0, comp: 0, centerY: breastCenterY, vRad };
      }

      const core = Math.pow(Math.max(0, 1.0 - r2 * 0.72), 0.52);
      const skirt = smoothstep(2.45, 0.12, r2);
      const upperSlopeBias = lerp(0.82 + 0.24 * shapeUpperFill, 1.08 + 0.12 * shapeLowerWeight, tLower);
      const dome = (core * 0.78 + skirt * 0.22) * skirt * upperSlopeBias;

      const projDepth = (0.168 * Math.pow(sideVol, 0.80) * shapeProjMod + 0.026 * fat) * fem * girth;
      const yawRad = clamp(0.24 + (spacing - 0.45) * 0.24 + shapeDivYaw, 0.08, 0.62);

      const outZ = projDepth * dome * Math.cos(yawRad) * anteriorWrap;
      const outX = sideSign * projDepth * dome * Math.sin(yawRad) * 0.58 * anteriorWrap;
      const hangY = -projDepth * dome * (0.20 + 0.30 * sidePtosis + 0.14 * ageNorm + 0.14 * shapeLowerWeight) * tLower * anteriorWrap;
      const symHorizWrap = 0.024 * Math.pow(sideVol, 0.65) * nx * dome * fem * anteriorWrap;

      const imfDist = Math.hypot(nx * 0.88, (dy + effVRad * 0.94) / (effVRad * 0.34));
      const imfCrease = -0.014 * Math.pow(sideVol, 0.65) * fem * gaussian(imfDist, 0.55) * smoothstep(0.15, -0.35, ny) * anteriorWrap;

      // Vertex-resolved Nipple-Areola Complex (NAC) centered symmetrically at each breast apex
      const apexOffX = sideSign * (0.012 + 0.022 * spacing + 0.028 * shapeDivYaw) * girth;
      const apexOffY = -(0.022 + 0.036 * sidePtosis + 0.018 * shapeLowerWeight) * vRad;
      const nacDist = Math.hypot(dx - apexOffX, dy - apexOffY);

      const areolaR = (0.034 + 0.008 * sideVol) * girth;
      const nippleR = 0.0175 * girth;
      const areolaProfile = smoothstep(areolaR, areolaR * 0.15, nacDist);
      const nippleTip = Math.pow(smoothstep(nippleR, 0.0, nacDist), 1.35);
      const nacProj = (0.006 * areolaProfile + 0.0145 * nippleTip) * fem * anteriorWrap;

      return {
        dx: outX + symHorizWrap + sideSign * nacProj * Math.sin(yawRad) * 0.55,
        dy: hangY,
        dz: outZ + imfCrease + nacProj * Math.cos(yawRad),
        imf: imfCrease,
        areola: clamp(areolaProfile * 0.92 * fem * anteriorWrap, 0, 1),
        dome,
        comp: (0.78 + 0.36 * sideVol + 0.25 * fat + 0.22 * ageNorm) * dome * fem,
        centerY: breastCenterY,
        vRad,
      };
    };

    const bL = evalBreastSide(-1);
    const bR = evalBreastSide(1);

    // Exact C1 partition-of-unity blend across sternum (wL = wR = 0.5 at xChest = 0 -> zero midline snap)
    const blendW = 0.028 * girth;
    const wR = smoothstep(-blendW, blendW, xChest);
    const wL = 1.0 - wR;

    const avgCenterY = 0.5 * (bL.centerY + bR.centerY);
    const avgVRad = 0.5 * (bL.vRad + bR.vRad);
    const sternalValley = -0.016 * fem * gaussian(xChest, 0.026 + 0.016 * spacing) * gaussian(yBase - avgCenterY, avgVRad * 0.85) * anteriorWrap;

    x += wL * bL.dx + wR * bR.dx;
    y += wL * bL.dy + wR * bR.dy;
    z += wL * bL.dz + wR * bR.dz + sternalValley;

    areolaMask = Math.max(areolaMask, wL * bL.areola + wR * bR.areola);
    shadeMod += (wL * bL.imf + wR * bR.imf) * 5.2 + sternalValley * 3.8;

    const combinedDome = wL * bL.dome + wR * bR.dome;
    if (combinedDome > 0.06) {
      chestSide = Math.abs(xChest) > 0.006 ? (xChest > 0 ? 1 : -1) : 0;
      compliance = Math.max(compliance, clamp(wL * bL.comp + wR * bR.comp, 0.25, 1.35));
    }
  }

  // -----------------------------------------------------------------
  // ANTERIOR CHEST: MASCULINE PECTORALS (Bilateral Mirror-Coherent 4 Shapes)
  // -----------------------------------------------------------------
  if (g > 0.01 && cosT > 0.0 && u > 0.50 && u < 0.88) {
    const pShape = anatomy.pecShape;
    let pWidth = 0.165;
    let pHeight = 0.115;
    let pDepth = 0.056;
    let pShelf = 0.016;

    if (pShape === 'broad') {
      pWidth = 0.195;
      pHeight = 0.122;
      pDepth = 0.052;
    } else if (pShape === 'sculpted') {
      pWidth = 0.172;
      pHeight = 0.116;
      pDepth = 0.076;
      pShelf = 0.024;
    } else if (pShape === 'lean') {
      pWidth = 0.152;
      pHeight = 0.105;
      pDepth = 0.036;
      pShelf = 0.009;
    }

    const pyCenter = (0.71 - 0.5) * height;
    const pecScale = (0.55 + 0.65 * mus + 0.38 * (chestVol - 0.25)) * g;

    const evalPecSide = (sideSign: -1 | 1): PecSideResult => {
      const pxCenter = sideSign * (0.135 * girth);
      const pdx = (xChest - pxCenter) / (pWidth * girth);
      const pdy = (yBase - pyCenter) / (pHeight * girth);
      const pecPlate = Math.exp(-0.5 * (Math.pow(Math.abs(pdx), 2.4) + Math.pow(Math.abs(pdy), 2.6)));
      const pecOut = pDepth * pecPlate * pecScale * frontMask;
      const pecInferiorCut = -pShelf * gaussian(yBase - (pyCenter - pHeight * 0.92 * girth), 0.022) * smoothstep(1.25, 0.15, Math.abs(pdx)) * pecScale * frontMask;
      const mnDist = Math.hypot(xChest - sideSign * 0.155 * girth, yBase - (pyCenter - pHeight * 0.56 * girth));
      const mnMask = smoothstep(0.020 * girth, 0.004 * girth, mnDist) * g * frontMask;
      return { out: pecOut, cut: pecInferiorCut, mn: mnMask };
    };

    const pL = evalPecSide(-1);
    const pR = evalPecSide(1);
    const pBlendW = 0.024 * girth;
    const pwR = smoothstep(-pBlendW, pBlendW, xChest);
    const pwL = 1.0 - pwR;

    const sternalFurrow = -0.014 * gaussian(xChest, 0.022) * gaussian(yBase - pyCenter, pHeight * 0.85) * pecScale * frontMask;
    const pecCut = pwL * pL.cut + pwR * pR.cut;
    const mnMask = pwL * pL.mn + pwR * pR.mn;

    z += (pwL * pL.out + pwR * pR.out) + pecCut + sternalFurrow + 0.005 * mnMask;
    shadeMod += (pecCut + sternalFurrow) * 4.5;
    areolaMask = Math.max(areolaMask, mnMask * 0.68);
  }

  // -----------------------------------------------------------------
  // ANTERIOR ABDOMEN: CLAVICLES, COSTAL ARCH, LINEA ALBA & UMBILICUS
  // -----------------------------------------------------------------
  if (frontMask > 0.01) {
    // Subtle clavicle ridge
    const clavicle = (0.009 + 0.007 * (1.0 - fat)) * gaussian(u - 0.845, 0.022) * smoothstep(0.06, 0.42, absSinT) * frontMask;

    // Epigastric hollow & costal ribcage arch
    const costalArch = (0.008 + 0.006 * (1.0 - fat)) * gaussian((u - 0.57) + 0.11 * absSinT, 0.032) * smoothstep(0.75, 0.12, absSinT) * frontMask;

    // Central vertical linea alba & rectus abdominis contours
    const lineaAlba = -(0.008 + 0.010 * mus * (1.0 - 0.65 * fat)) * gaussian(x, 0.024) * smoothstep(0.24, 0.34, u) * smoothstep(0.64, 0.54, u) * frontMask;
    const rectusCol = (0.010 + 0.014 * mus * (1.0 - 0.65 * fat)) * gaussian(Math.abs(x) - 0.062 * girth, 0.036) * smoothstep(0.26, 0.36, u) * smoothstep(0.62, 0.52, u) * frontMask;
    const absSegments = 0.0045 * mus * (1.0 - 0.72 * fat) * Math.sin((u - 0.36) * 34.0) * smoothstep(0.32, 0.38, u) * smoothstep(0.58, 0.52, u) * gaussian(Math.abs(x) - 0.06 * girth, 0.045) * frontMask;

    // Soft feminine/adipose lower abdominal belly curve
    const lowerBelly = (0.016 * fem + 0.036 * fat) * gaussian(u - 0.265, 0.095) * gaussian(x, 0.15 * girth) * frontMask;

    // Bilateral iliac / inguinal V-furrows
    const iliacLine = -(0.009 + 0.008 * mus * (1.0 - 0.5 * fat)) * gaussian((u - 0.255) - 0.45 * (Math.abs(x) - 0.08 * girth), 0.024) * smoothstep(0.05, 0.14, Math.abs(x)) * smoothstep(0.30, 0.18, Math.abs(x)) * frontMask;

    // Vertex-resolved Umbilicus (Belly Button) with superior hood & deep ovoid pit
    const navelY = (0.375 - 0.5) * height;
    const nDx = x / (0.024 * girth);
    const nDy = (y - navelY) / (0.028 * girth);
    const navelPit = -0.020 * Math.exp(-0.5 * (nDx * nDx + nDy * nDy)) * frontMask;
    const periumbilical = -0.006 * Math.exp(-0.5 * (nDx * nDx * 0.28 + nDy * nDy * 0.26)) * frontMask;
    const navelHood = 0.0055 * gaussian(x, 0.024 * girth) * gaussian(y - (navelY + 0.022 * girth), 0.014 * girth) * frontMask;

    z += clavicle + costalArch + lineaAlba + rectusCol + absSegments + lowerBelly + iliacLine + navelPit + periumbilical + navelHood;
    shadeMod += (lineaAlba * 2.8 + iliacLine * 3.0 + navelPit * 8.5 + periumbilical * 3.2);
  }

  // -----------------------------------------------------------------
  // POSTERIOR BACK, SCAPULAE & GLUTEAL REGION ON TORSO
  // -----------------------------------------------------------------
  if (backMask > 0.01) {
    const spineFurrow = -(0.014 + 0.010 * mus) * gaussian(x, 0.026) * smoothstep(0.18, 0.30, u) * smoothstep(0.88, 0.76, u) * backMask;
    const erectorSpinae = (0.012 + 0.014 * mus) * gaussian(Math.abs(x) - 0.068 * girth, 0.044) * smoothstep(0.24, 0.38, u) * smoothstep(0.82, 0.68, u) * backMask;
    const scapulaWing = (0.015 + 0.012 * mus) * gaussian(Math.abs(x) - 0.125 * girth, 0.062) * gaussian(u - 0.735, 0.085) * backMask;
    const dimplesVenus = -0.009 * gaussian(Math.abs(x) - 0.056 * girth, 0.022) * gaussian(u - 0.285, 0.026) * backMask;

    // Bilateral Gluteus Maximus domes, intergluteal cleft & infragluteal fold
    const gluteVol = (0.088 * fem + 0.052 * g + 0.046 * fat + 0.028 * mus) * girth;
    const gluteDome = gluteVol * gaussian(Math.abs(x) - 0.118 * girth, 0.098 * girth) * gaussian(u - 0.165, 0.105) * backMask;
    const gluteCleft = -(0.036 + 0.020 * fem + 0.014 * fat) * gaussian(x, 0.026) * gaussian(u - 0.155, 0.105) * backMask;
    const gluteFold = -0.016 * gaussian(u - 0.068, 0.022) * smoothstep(0.03, 0.16, Math.abs(x)) * backMask;

    z -= (spineFurrow + erectorSpinae + scapulaWing + dimplesVenus + gluteDome + gluteCleft + gluteFold);
    shadeMod += (spineFurrow * 3.5 + dimplesVenus * 4.5 + gluteCleft * 6.0 + gluteFold * 4.5);

    if (gluteDome > 0.012) {
      compliance = Math.max(compliance, clamp(0.55 + 0.35 * fat + 0.20 * fem, 0.3, 1.15));
    }
  }

  return { x, y, z, compliance, shadeMod, areolaMask, chestSide };
}
