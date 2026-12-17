// Unified Cloth Solver Orchestrator & Backend Router (Phase 3 Slice S5).
// Coordinates garment building, hybrid WebGPU NeDO / CPU VBD-DAT stepping,
// and bidirectional soft-tissue reaction force output with zero DOM dependencies.
import { VERT_COUNT, type MeshBuffers } from '../anatomy/meshBuffers';
import type { ClothExportSource } from '../io/objExporter';
import type { AnatomyState, ClothState, PartId } from '../state/studioState';
import type { ClothBuffers } from './clothBuffers';
import { accumulateBodyReactionForces, type CouplingResult } from './coupling';
import {
  type ClothPullInput,
  type ClothSolverBackend,
  type ClothSolverDiagnostics,
  type ClothStepParams,
  VbdDatCpuSolver,
} from './cpu/vbdDatCpuSolver';
import { buildGarment } from './garments';
import {
  stepClothMoisture,
  updateClothVertexColors,
  type MoistureStepParams,
  type MoistureStepResult,
} from './moistureCoupling';
import type { NedoGpuSolver } from './webgpu/nedoGpuSolver';

export interface ClothEngineStepResult {
  readonly diagnostics: ClothSolverDiagnostics | null;
  readonly coupling: CouplingResult | null;
  readonly moisture: MoistureStepResult | null;
  readonly backend: ClothSolverBackend;
}

/**
 * Pure simulation coordinator routing between `NedoGpuSolver` (WebGPU) and `VbdDatCpuSolver` (CPU).
 */
export class ClothEngine {
  private readonly cpuSolver = new VbdDatCpuSolver();
  private gpuSolver: NedoGpuSolver | null = null;
  private cloth: ClothBuffers | null = null;
  private readonly reactionForces = new Float32Array(VERT_COUNT * 3);
  private lastKey = '';
  private lastBackend: ClothSolverBackend = 'cpu-vbd';

  public setGpuSolver(solver: NedoGpuSolver | null): void {
    this.gpuSolver = solver;
    if (solver) {
      solver.invalidateStaleReadbacks();
    }
  }

  public getBackend(): ClothSolverBackend {
    if (this.gpuSolver && !this.gpuSolver.isLost) {
      return 'webgpu';
    }
    return this.lastBackend === 'webgpu' && this.gpuSolver && !this.gpuSolver.isLost
      ? 'webgpu'
      : 'cpu-vbd';
  }

  public getCloth(): ClothBuffers | null {
    return this.cloth;
  }

  /** Returns `undefined` when no garment is active so `softBodySolver.ts` executes untouched Phase 2 path. */
  public getReactionForces(): Float32Array | undefined {
    return this.cloth ? this.reactionForces : undefined;
  }

  public getExportSource(): ClothExportSource | null {
    if (!this.cloth) return null;
    return {
      positions: this.cloth.positions,
      restPos: this.cloth.restPos,
      normals: this.cloth.normals,
      uvs: this.cloth.uvs,
      indices: this.cloth.indices,
      garment: this.cloth.garment,
      fabric: this.cloth.fabric,
      includeGarment: true,
    };
  }

  /** Rebuilds the garment when `(garment, fabric, fitScale, part)` changes or `forceRebuild` is set. */
  public syncGarment(
    clothState: Readonly<ClothState>,
    part: PartId,
    bodyBuffers: Pick<MeshBuffers, 'restPos' | 'normals' | 'clothPressure'>,
    anatomy: Pick<Readonly<AnatomyState>, 'chestOffsetX' | 'girth'>,
    forceRebuild = false,
  ): boolean {
    if (clothState.garment === 'none') {
      const changed = this.cloth !== null;
      this.cloth = null;
      this.lastKey = 'none';
      this.reactionForces.fill(0);
      bodyBuffers.clothPressure.fill(0);
      this.gpuSolver?.invalidateStaleReadbacks();
      return changed;
    }

    const key = `${clothState.garment}:${clothState.fabric}:${clothState.fitScale.toFixed(3)}:${part}`;
    if (!forceRebuild && this.cloth && this.lastKey === key) {
      return false;
    }

    this.cloth = buildGarment(
      clothState.garment,
      clothState.fabric,
      clothState.fitScale,
      bodyBuffers,
      part,
      anatomy,
    );
    this.lastKey = key;
    this.reactionForces.fill(0);
    bodyBuffers.clothPressure.fill(0);
    this.gpuSolver?.invalidateStaleReadbacks();
    return true;
  }

  /** Resets active garment vertices back to tailored rest drape & zeroes velocities/reactions. */
  public resetDrape(bodyBuffers?: Pick<MeshBuffers, 'clothPressure'>): void {
    if (!this.cloth) return;
    this.cloth.positions.set(this.cloth.initialPositions);
    this.cloth.prevPos.set(this.cloth.initialPositions);
    this.cloth.velocities.fill(0);
    this.cloth.wetness.fill(0);
    this.cloth.strain.fill(0);
    this.cloth.contactForceOnCloth.fill(0);
    this.cloth.contactGap.fill(0.02);
    this.reactionForces.fill(0);
    bodyBuffers?.clothPressure.fill(0);
    this.gpuSolver?.invalidateStaleReadbacks();
  }

  /** Steps cloth dynamics against live body buffers and accumulates equal-and-opposite reaction forces. */
  public step(
    bodyBuffers: Pick<
      MeshBuffers,
      'positions' | 'normals' | 'indices' | 'compliance' | 'clothPressure' | 'colors'
    >,
    dt: number,
    clothState: Readonly<ClothState>,
    gravity: number,
    options?: {
      readonly symmetricBody?: boolean;
      readonly pull?: ClothPullInput;
      readonly moisture?: MoistureStepParams;
    },
  ): ClothEngineStepResult {
    if (!this.cloth || clothState.garment === 'none') {
      this.reactionForces.fill(0);
      return {
        diagnostics: null,
        coupling: null,
        moisture: null,
        backend: this.getBackend(),
      };
    }

    const stepParams: ClothStepParams = {
      stiffnessScale: clothState.stiffnessScale,
      friction: clothState.friction,
      iterations: clothState.iterations,
      gravity,
      symmetricBody: options?.symmetricBody,
    };

    let diagnostics: ClothSolverDiagnostics;
    if (this.gpuSolver && !this.gpuSolver.isLost) {
      if (this.gpuSolver.stagedCompletions === 0) {
        this.cpuSolver.step(
          this.cloth,
          bodyBuffers.positions,
          bodyBuffers.normals,
          bodyBuffers.indices,
          dt,
          stepParams,
          options?.pull,
        );
      }
      diagnostics = this.gpuSolver.step(
        this.cloth,
        bodyBuffers.positions,
        bodyBuffers.normals,
        bodyBuffers.indices,
        dt,
        stepParams,
        options?.pull,
      );
      this.lastBackend = 'webgpu';
    } else {
      diagnostics = this.cpuSolver.step(
        this.cloth,
        bodyBuffers.positions,
        bodyBuffers.normals,
        bodyBuffers.indices,
        dt,
        stepParams,
        options?.pull,
      );
      this.lastBackend = 'cpu-vbd';
    }

    const moisture = options?.moisture
      ? stepClothMoisture(this.cloth, dt, options.moisture)
      : null;

    updateClothVertexColors(
      this.cloth,
      bodyBuffers.colors,
      bodyBuffers.indices,
      clothState.showClothHeatmap,
    );

    const coupling = accumulateBodyReactionForces(this.cloth, bodyBuffers, this.reactionForces, {
      symmetricBody: options?.symmetricBody,
    });

    return {
      diagnostics,
      coupling,
      moisture,
      backend: this.lastBackend,
    };
  }
}
