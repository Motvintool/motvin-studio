/**
 * The part of WebGPU the renderer uses (TypeScript's DOM library leaves WebGPU out). Written from the WebGPU spec;
 * only what `gl/webgpu/` calls is here, so a wrong call is a type error rather than a surprise in the browser.
 */
interface Navigator {
  readonly gpu?: GPU;
}
interface WorkerNavigator {
  readonly gpu?: GPU;
}

interface GPU {
  requestAdapter(options?: { powerPreference?: 'low-power' | 'high-performance' }): Promise<GPUAdapter | null>;
  getPreferredCanvasFormat(): GPUTextureFormat;
}

interface GPUAdapter {
  readonly features: ReadonlySet<string>;
  readonly limits: GPUSupportedLimits;
  readonly info: { vendor: string; architecture: string; device: string; description: string };
  requestDevice(descriptor?: { requiredFeatures?: string[]; requiredLimits?: Record<string, number> }): Promise<GPUDevice>;
}

interface GPUSupportedLimits {
  readonly maxTextureDimension2D: number;
  readonly maxBufferSize: number;
  readonly maxUniformBufferBindingSize: number;
  readonly maxStorageBufferBindingSize: number;
  readonly minUniformBufferOffsetAlignment: number;
}

type GPUTextureFormat = 'rgba8unorm' | 'bgra8unorm' | 'rgba32float' | 'stencil8' | 'depth24plus-stencil8' | 'r8unorm';

declare const GPUBufferUsage: {
  readonly VERTEX: number;
  readonly UNIFORM: number;
  readonly STORAGE: number;
  readonly COPY_SRC: number;
  readonly COPY_DST: number;
  readonly INDEX: number;
};
declare const GPUTextureUsage: {
  readonly COPY_SRC: number;
  readonly COPY_DST: number;
  readonly TEXTURE_BINDING: number;
  readonly STORAGE_BINDING: number;
  readonly RENDER_ATTACHMENT: number;
};
declare const GPUShaderStage: {
  readonly VERTEX: number;
  readonly FRAGMENT: number;
  readonly COMPUTE: number;
};

interface GPUDeviceLostInfo {
  readonly reason: 'unknown' | 'destroyed';
  readonly message: string;
}
interface GPUError {
  readonly message: string;
}
interface GPUUncapturedErrorEvent extends Event {
  readonly error: GPUError;
}

interface GPUDevice extends EventTarget {
  readonly features: ReadonlySet<string>;
  readonly limits: GPUSupportedLimits;
  readonly queue: GPUQueue;
  readonly lost: Promise<GPUDeviceLostInfo>;
  onuncapturederror: ((ev: GPUUncapturedErrorEvent) => void) | null;
  label: string;
  destroy(): void;
  createBuffer(descriptor: { size: number; usage: number; mappedAtCreation?: boolean; label?: string }): GPUBuffer;
  createTexture(descriptor: GPUTextureDescriptor): GPUTexture;
  createSampler(descriptor?: GPUSamplerDescriptor): GPUSampler;
  createShaderModule(descriptor: { code: string; label?: string }): GPUShaderModule;
  createBindGroupLayout(descriptor: { entries: GPUBindGroupLayoutEntry[]; label?: string }): GPUBindGroupLayout;
  createPipelineLayout(descriptor: { bindGroupLayouts: GPUBindGroupLayout[]; label?: string }): GPUPipelineLayout;
  createBindGroup(descriptor: { layout: GPUBindGroupLayout; entries: GPUBindGroupEntry[]; label?: string }): GPUBindGroup;
  createRenderPipeline(descriptor: GPURenderPipelineDescriptor): GPURenderPipeline;
  createComputePipeline(descriptor: {
    layout: GPUPipelineLayout | 'auto';
    compute: { module: GPUShaderModule; entryPoint?: string };
    label?: string;
  }): GPUComputePipeline;
  createCommandEncoder(descriptor?: { label?: string }): GPUCommandEncoder;
  pushErrorScope(filter: 'validation' | 'out-of-memory' | 'internal'): void;
  popErrorScope(): Promise<GPUError | null>;
}

interface GPUQueue {
  submit(commandBuffers: GPUCommandBuffer[]): void;
  writeBuffer(buffer: GPUBuffer, bufferOffset: number, data: ArrayBufferView | ArrayBuffer, dataOffset?: number, size?: number): void;
  writeTexture(
    destination: { texture: GPUTexture; mipLevel?: number; origin?: GPUOrigin },
    data: ArrayBufferView | ArrayBuffer,
    dataLayout: { offset?: number; bytesPerRow?: number; rowsPerImage?: number },
    size: GPUExtent,
  ): void;
  copyExternalImageToTexture(
    source: { source: ImageBitmap | HTMLImageElement | HTMLCanvasElement | OffscreenCanvas | HTMLVideoElement; origin?: GPUOrigin; flipY?: boolean },
    destination: { texture: GPUTexture; mipLevel?: number; origin?: GPUOrigin; premultipliedAlpha?: boolean; colorSpace?: 'srgb' | 'display-p3' },
    copySize: GPUExtent,
  ): void;
  onSubmittedWorkDone(): Promise<void>;
}

type GPUOrigin = { x?: number; y?: number; z?: number } | number[];
type GPUExtent = { width: number; height?: number; depthOrArrayLayers?: number } | number[];

interface GPUBuffer {
  readonly size: number;
  destroy(): void;
  getMappedRange(offset?: number, size?: number): ArrayBuffer;
  unmap(): void;
}

interface GPUTextureDescriptor {
  size: GPUExtent;
  format: GPUTextureFormat;
  usage: number;
  mipLevelCount?: number;
  sampleCount?: number;
  dimension?: '1d' | '2d' | '3d';
  label?: string;
}
interface GPUTexture {
  readonly width: number;
  readonly height: number;
  readonly format: GPUTextureFormat;
  readonly mipLevelCount: number;
  readonly sampleCount: number;
  createView(descriptor?: { baseMipLevel?: number; mipLevelCount?: number; format?: GPUTextureFormat; dimension?: '2d'; label?: string }): GPUTextureView;
  destroy(): void;
}
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
interface GPUTextureView {}
interface GPUSamplerDescriptor {
  magFilter?: 'nearest' | 'linear';
  minFilter?: 'nearest' | 'linear';
  mipmapFilter?: 'nearest' | 'linear';
  addressModeU?: 'clamp-to-edge' | 'repeat' | 'mirror-repeat';
  addressModeV?: 'clamp-to-edge' | 'repeat' | 'mirror-repeat';
  lodMinClamp?: number;
  lodMaxClamp?: number;
  label?: string;
}
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
interface GPUSampler {}
interface GPUShaderModule {
  getCompilationInfo(): Promise<{ messages: { type: 'error' | 'warning' | 'info'; message: string; lineNum: number; linePos: number }[] }>;
}
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
interface GPUBindGroupLayout {}
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
interface GPUPipelineLayout {}
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
interface GPUBindGroup {}
interface GPUBindGroupLayoutEntry {
  binding: number;
  visibility: number;
  buffer?: { type?: 'uniform' | 'storage' | 'read-only-storage'; hasDynamicOffset?: boolean; minBindingSize?: number };
  sampler?: { type?: 'filtering' | 'non-filtering' | 'comparison' };
  texture?: { sampleType?: 'float' | 'unfilterable-float' | 'uint' | 'sint'; viewDimension?: '2d'; multisampled?: boolean };
  storageTexture?: { access?: 'write-only' | 'read-only' | 'read-write'; format: GPUTextureFormat; viewDimension?: '2d' };
}
interface GPUBindGroupEntry {
  binding: number;
  resource: GPUSampler | GPUTextureView | { buffer: GPUBuffer; offset?: number; size?: number };
}

type GPUBlendFactor = 'zero' | 'one' | 'src-alpha' | 'one-minus-src-alpha' | 'dst-alpha' | 'one-minus-dst-alpha' | 'src' | 'dst';
interface GPUBlendComponent {
  operation?: 'add';
  srcFactor?: GPUBlendFactor;
  dstFactor?: GPUBlendFactor;
}
type GPUCompareFunction = 'never' | 'less' | 'equal' | 'less-equal' | 'greater' | 'not-equal' | 'greater-equal' | 'always';
type GPUStencilOperation = 'keep' | 'zero' | 'replace' | 'invert' | 'increment-clamp' | 'decrement-clamp' | 'increment-wrap' | 'decrement-wrap';
interface GPUStencilFaceState {
  compare?: GPUCompareFunction;
  failOp?: GPUStencilOperation;
  depthFailOp?: GPUStencilOperation;
  passOp?: GPUStencilOperation;
}
interface GPUVertexAttribute {
  format: 'float32' | 'float32x2' | 'float32x3' | 'float32x4' | 'unorm8x4' | 'uint8x4' | 'uint32';
  offset: number;
  shaderLocation: number;
}
interface GPUVertexBufferLayout {
  arrayStride: number;
  stepMode?: 'vertex' | 'instance';
  attributes: GPUVertexAttribute[];
}
interface GPURenderPipelineDescriptor {
  layout: GPUPipelineLayout | 'auto';
  vertex: { module: GPUShaderModule; entryPoint?: string; buffers?: GPUVertexBufferLayout[]; constants?: Record<string, number> };
  fragment?: {
    module: GPUShaderModule;
    entryPoint?: string;
    targets: ({ format: GPUTextureFormat; blend?: { color: GPUBlendComponent; alpha: GPUBlendComponent }; writeMask?: number } | null)[];
    constants?: Record<string, number>;
  };
  primitive?: { topology?: 'triangle-list' | 'triangle-strip'; frontFace?: 'ccw' | 'cw'; cullMode?: 'none' | 'front' | 'back' };
  depthStencil?: {
    format: GPUTextureFormat;
    depthWriteEnabled?: boolean;
    depthCompare?: GPUCompareFunction;
    stencilFront?: GPUStencilFaceState;
    stencilBack?: GPUStencilFaceState;
    stencilReadMask?: number;
    stencilWriteMask?: number;
  };
  multisample?: { count?: number; alphaToCoverageEnabled?: boolean };
  label?: string;
}
declare const GPUColorWrite: { readonly RED: number; readonly GREEN: number; readonly BLUE: number; readonly ALPHA: number; readonly ALL: number };

interface GPURenderPipeline {
  getBindGroupLayout(index: number): GPUBindGroupLayout;
}
interface GPUComputePipeline {
  getBindGroupLayout(index: number): GPUBindGroupLayout;
}

interface GPURenderPassColorAttachment {
  view: GPUTextureView;
  resolveTarget?: GPUTextureView;
  clearValue?: { r: number; g: number; b: number; a: number } | number[];
  loadOp: 'load' | 'clear';
  storeOp: 'store' | 'discard';
}
interface GPURenderPassDescriptor {
  colorAttachments: (GPURenderPassColorAttachment | null)[];
  depthStencilAttachment?: {
    view: GPUTextureView;
    stencilClearValue?: number;
    stencilLoadOp?: 'load' | 'clear';
    stencilStoreOp?: 'store' | 'discard';
    depthClearValue?: number;
    depthLoadOp?: 'load' | 'clear';
    depthStoreOp?: 'store' | 'discard';
    depthReadOnly?: boolean;
    stencilReadOnly?: boolean;
  };
  label?: string;
}
interface GPUCommandEncoder {
  beginRenderPass(descriptor: GPURenderPassDescriptor): GPURenderPassEncoder;
  beginComputePass(descriptor?: { label?: string }): GPUComputePassEncoder;
  copyTextureToTexture(
    source: { texture: GPUTexture; mipLevel?: number; origin?: GPUOrigin },
    destination: { texture: GPUTexture; mipLevel?: number; origin?: GPUOrigin },
    copySize: GPUExtent,
  ): void;
  copyBufferToBuffer(source: GPUBuffer, sourceOffset: number, destination: GPUBuffer, destinationOffset: number, size: number): void;
  finish(descriptor?: { label?: string }): GPUCommandBuffer;
}
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
interface GPUCommandBuffer {}
interface GPURenderPassEncoder {
  setPipeline(pipeline: GPURenderPipeline): void;
  setBindGroup(index: number, bindGroup: GPUBindGroup, dynamicOffsets?: number[]): void;
  setVertexBuffer(slot: number, buffer: GPUBuffer, offset?: number, size?: number): void;
  setViewport(x: number, y: number, width: number, height: number, minDepth: number, maxDepth: number): void;
  setScissorRect(x: number, y: number, width: number, height: number): void;
  setStencilReference(reference: number): void;
  draw(vertexCount: number, instanceCount?: number, firstVertex?: number, firstInstance?: number): void;
  end(): void;
}
interface GPUComputePassEncoder {
  setPipeline(pipeline: GPUComputePipeline): void;
  setBindGroup(index: number, bindGroup: GPUBindGroup, dynamicOffsets?: number[]): void;
  dispatchWorkgroups(x: number, y?: number, z?: number): void;
  end(): void;
}

interface GPUCanvasContext {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  configure(configuration: {
    device: GPUDevice;
    format: GPUTextureFormat;
    usage?: number;
    alphaMode?: 'opaque' | 'premultiplied';
    colorSpace?: 'srgb' | 'display-p3';
  }): void;
  unconfigure(): void;
  getCurrentTexture(): GPUTexture;
}
interface HTMLCanvasElement {
  getContext(contextId: 'webgpu'): GPUCanvasContext | null;
}
interface OffscreenCanvas {
  getContext(contextId: 'webgpu'): GPUCanvasContext | null;
}
