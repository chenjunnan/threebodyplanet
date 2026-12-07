import { WebGPUEngine } from '@babylonjs/core/Engines/webgpuEngine';
import '@babylonjs/core/Engines/WebGPU/Extensions/engine.query';
import glslangJs from '@babylonjs/core/assets/glslang/glslang.js?url';
import glslangWasm from '@babylonjs/core/assets/glslang/glslang.wasm?url';
import twgslJs from '@babylonjs/core/assets/twgsl/twgsl.js?url';
import twgslWasm from '@babylonjs/core/assets/twgsl/twgsl.wasm?url';

export async function createWebGPU(canvas: HTMLCanvasElement, antialias: boolean) {
  const features: GPUFeatureName[] = ['texture-compression-bc', 'texture-compression-etc2',
    'texture-compression-astc', 'float32-filterable'];
  if (new URLSearchParams(location.search).get('gpu-timing') !== '0') features.push('timestamp-query');
  const engine = new WebGPUEngine(canvas, {
    antialias,
    stencil: false,
    deviceDescriptor: {requiredFeatures: features},
  });
  try {
    await engine.initAsync(
      {jsPath: glslangJs, wasmPath: glslangWasm},
      {jsPath: twgslJs, wasmPath: twgslWasm},
    );
    if (!engine.getCaps().textureFloat || !engine.getCaps().textureHalfFloatRender) {
      throw Error('REQUIRED_TEXTURE_FORMAT_UNAVAILABLE');
    }
    return engine;
  } catch (error) {
    engine.dispose();
    throw error;
  }
}
