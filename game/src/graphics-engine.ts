import { Engine } from '@babylonjs/core/Engines/engine';
import { graphicsCapabilities, type RequestedBackend } from './graphics-capabilities';

export function requestedBackend(value: string | null): RequestedBackend {
  return value === 'webgpu' || value === 'auto' ? value : 'webgl';
}

export async function createGraphics(canvas: HTMLCanvasElement, request: RequestedBackend, antialias: boolean) {
  let fallbackReason: string | null = null;
  if (request === 'auto') fallbackReason = 'STABLE_WEBGL2_DEFAULT';
  if (request === 'webgpu') {
    if (!('gpu' in navigator)) {
      fallbackReason = 'WEBGPU_API_UNAVAILABLE';
    } else {
      try {
        const {createWebGPU} = await import('./webgpu-engine');
        const engine = await createWebGPU(canvas, antialias);
        const capabilities = graphicsCapabilities(engine, canvas, request, null);
        return {engine, canvas, capabilities};
      } catch (error) {
        fallbackReason = 'WEBGPU_INIT_FAILED: ' + String(error);
        // The browser binds each canvas to its first context API.
        const replacement = canvas.cloneNode(false) as HTMLCanvasElement;
        canvas.replaceWith(replacement);
        canvas = replacement;
      }
    }
  }
  const engine = new Engine(canvas, antialias, {preserveDrawingBuffer: false, stencil: false});
  return {engine, canvas, capabilities: graphicsCapabilities(engine, canvas, request, fallbackReason)};
}
