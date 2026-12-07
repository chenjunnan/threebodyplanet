import type { Engine } from '@babylonjs/core/Engines/engine';
import type { WebGPUEngine } from '@babylonjs/core/Engines/webgpuEngine';

export type RequestedBackend = 'webgl' | 'webgpu' | 'auto';
export type ActiveBackend = 'webgl2' | 'webgl1' | 'webgpu';

export function graphicsCapabilities(
  engine: Engine | WebGPUEngine,
  canvas: HTMLCanvasElement,
  requested: RequestedBackend,
  fallbackReason: string | null,
) {
  const caps = engine.getCaps();
  const gl = engine.isWebGPU ? null : canvas.getContext('webgl2');
  const identity = gl?.getExtension('WEBGL_debug_renderer_info');
  const device = 'currentLimits' in engine ? engine : null;
  const info = device?.getInfo() ?? {
    renderer: gl?.getParameter(identity?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) as string | undefined,
    vendor: gl?.getParameter(identity?.UNMASKED_VENDOR_WEBGL ?? gl.VENDOR) as string | undefined,
    version: gl?.getParameter(gl.VERSION) as string | undefined,
  };
  const renderer = info.renderer || null;
  // Browser privacy policies can hide the device, so only identify explicit software drivers.
  const software = !!renderer && /swiftshader|llvmpipe|softpipe|software rasterizer|warp software/i.test(renderer);
  return {
    backendRequested: requested,
    backendActive: (engine.isWebGPU ? 'webgpu' : gl ? 'webgl2' : 'webgl1') as ActiveBackend,
    fallbackReason,
    deviceCreated: true,
    browserExposesWebGPU: 'gpu' in navigator,
    renderer,
    vendor: info.vendor || null,
    driver: info.version || null,
    adapterName: engine.isWebGPU ? renderer : null,
    hardwareAccelerationKnown: software ? false : null,
    maxTextureSize: caps.maxTextureSize,
    max3DTextureSize: device?.currentLimits.maxTextureDimension3D ??
      (gl?.getParameter(gl.MAX_3D_TEXTURE_SIZE) as number | null) ?? null,
    maxTextureArrayLayers: device?.currentLimits.maxTextureArrayLayers ?? caps.texture2DArrayMaxLayerCount ?? null,
    floatTextures: caps.textureFloat,
    halfFloatRenderTargets: caps.textureHalfFloatRender,
    floatLinearFiltering: caps.textureFloatLinearFiltering,
    gpuTimestampQuery: device ? device.enabledExtensions.includes('timestamp-query') : !!caps.timerQuery,
    computeShader: caps.supportComputeShaders,
    supportedTextureCompression: [
      caps.astc && 'ASTC', caps.bptc && 'BPTC', caps.s3tc && 'S3TC',
      caps.etc2 && 'ETC2', caps.etc1 && 'ETC1', caps.pvrtc && 'PVRTC',
    ].filter(Boolean) as string[],
    defaultFramebufferAntialias: gl?.getContextAttributes()?.antialias ?? null,
    defaultFramebufferSamples: gl?.getParameter(gl.SAMPLES) as number | null ?? null,
  };
}
