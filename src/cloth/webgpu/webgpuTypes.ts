// Self-contained WebGPU compute interfaces and constants (Phase 3 Slice S4).
// Avoids DOM/window coupling and requires no external @webgpu/types devDependency.

export const GPU_BUFFER_USAGE = {
  MAP_READ: 0x0001,
  MAP_WRITE: 0x0002,
  COPY_SRC: 0x0004,
  COPY_DST: 0x0008,
  UNIFORM: 0x0040,
  STORAGE: 0x0080,
  INDIRECT: 0x0100,
} as const;

export const GPU_MAP_MODE = {
  READ: 0x0001,
  WRITE: 0x0002,
} as const;

export const GPU_SHADER_STAGE = {
  COMPUTE: 0x0004,
} as const;

export interface WebGpuBuffer {
  readonly size: number;
  readonly mapState?: 'unmapped' | 'pending' | 'mapped';
  mapAsync(mode: number, offset?: number, size?: number): Promise<void>;
  getMappedRange(offset?: number, size?: number): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}

export interface WebGpuShaderModule {
  getCompilationInfo?(): Promise<{
    messages: ReadonlyArray<{ type: 'error' | 'warning' | 'info'; message: string; lineNum?: number }>;
  }>;
}

export interface WebGpuBindGroupLayout {}

export interface WebGpuPipelineLayout {}

export interface WebGpuBindGroup {}

export interface WebGpuComputePipeline {
  getBindGroupLayout(index: number): WebGpuBindGroupLayout;
}

export interface WebGpuComputePassEncoder {
  setPipeline(pipeline: WebGpuComputePipeline): void;
  setBindGroup(index: number, bindGroup: WebGpuBindGroup): void;
  dispatchWorkgroups(workgroupCountX: number, workgroupCountY?: number, workgroupCountZ?: number): void;
  dispatchWorkgroupsIndirect?(indirectBuffer: WebGpuBuffer, indirectOffset: number): void;
  end(): void;
}

export interface WebGpuCommandBuffer {}

export interface WebGpuCommandEncoder {
  beginComputePass(descriptor?: { label?: string }): WebGpuComputePassEncoder;
  copyBufferToBuffer(
    source: WebGpuBuffer,
    sourceOffset: number,
    destination: WebGpuBuffer,
    destinationOffset: number,
    size: number,
  ): void;
  finish(): WebGpuCommandBuffer;
}

export interface WebGpuQueue {
  submit(commandBuffers: ReadonlyArray<WebGpuCommandBuffer>): void;
  writeBuffer(
    buffer: WebGpuBuffer,
    bufferOffset: number,
    data: ArrayBufferView | ArrayBuffer,
    dataOffset?: number,
    size?: number,
  ): void;
}

export interface WebGpuDeviceLostInfo {
  readonly reason: string;
  readonly message: string;
}

export interface WebGpuDevice {
  readonly features: ReadonlySet<string>;
  readonly limits: {
    readonly maxStorageBuffersPerShaderStage?: number;
    readonly maxComputeWorkgroupSizeX?: number;
  };
  readonly queue: WebGpuQueue;
  readonly lost: Promise<WebGpuDeviceLostInfo>;
  createBuffer(descriptor: {
    label?: string;
    size: number;
    usage: number;
    mappedAtCreation?: boolean;
  }): WebGpuBuffer;
  createShaderModule(descriptor: { label?: string; code: string }): WebGpuShaderModule;
  createBindGroupLayout?(descriptor: {
    label?: string;
    entries: ReadonlyArray<{
      binding: number;
      visibility: number;
      buffer: { type: 'uniform' | 'storage' | 'read-only-storage' };
    }>;
  }): WebGpuBindGroupLayout;
  createPipelineLayout?(descriptor: {
    bindGroupLayouts: ReadonlyArray<WebGpuBindGroupLayout>;
  }): WebGpuPipelineLayout;
  createComputePipeline(descriptor: {
    label?: string;
    layout: 'auto' | WebGpuPipelineLayout;
    compute: { module: WebGpuShaderModule; entryPoint: string };
  }): WebGpuComputePipeline;
  createBindGroup(descriptor: {
    label?: string;
    layout: WebGpuBindGroupLayout;
    entries: ReadonlyArray<{
      binding: number;
      resource: { buffer: WebGpuBuffer; offset?: number; size?: number };
    }>;
  }): WebGpuBindGroup;
  createCommandEncoder(descriptor?: { label?: string }): WebGpuCommandEncoder;
  destroy(): void;
}

export interface WebGpuAdapter {
  readonly features: ReadonlySet<string>;
  requestDevice(descriptor?: {
    requiredFeatures?: ReadonlyArray<string>;
  }): Promise<WebGpuDevice | null>;
}

export interface WebGpuNavigatorGpu {
  requestAdapter(options?: { powerPreference?: 'high-performance' | 'low-power' }): Promise<WebGpuAdapter | null>;
}

/** Reads `navigator.gpu` cleanly via `globalThis` with zero `window`/`document` coupling. */
export function getNavigatorGpu(): WebGpuNavigatorGpu | null {
  const nav = (globalThis as { navigator?: { gpu?: WebGpuNavigatorGpu } }).navigator;
  return nav?.gpu ?? null;
}
