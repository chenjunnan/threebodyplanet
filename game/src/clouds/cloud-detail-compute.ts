import { StorageBuffer } from '@babylonjs/core/Buffers/storageBuffer';
import { ComputeShader } from '@babylonjs/core/Compute/computeShader';
import type { WebGPUEngine } from '@babylonjs/core/Engines/webgpuEngine';
import { cloudGrain } from './weather-atlas';

import computeSource from './cloud-detail.wgsl?raw';

export async function buildCloudDetailGPU(engine: WebGPUEngine, edge: number, seed: number) {
  if (![32, 64, 128].includes(edge)) throw Error('CLOUD_DETAIL_EDGE_OUT_OF_RANGE');
  const grain = cloudGrain(seed);
  const input = new StorageBuffer(engine, grain.byteLength, undefined, 'Cloud cellular seeds');
  const output = new StorageBuffer(engine, edge ** 3, undefined, 'Cloud cellular R8');
  try {
    input.update(grain);
    const shader = new ComputeShader('Cloud cellular erosion', engine, {computeSource}, {
      bindingsMapping: {grain: {group: 0, binding: 0}, detail: {group: 0, binding: 1}},
    });
    shader.setStorageBuffer('grain', input);
    shader.setStorageBuffer('detail', output);
    // Dispatch is async with respect to the device. Babylon submits naturally with the frame.
    const deadline = performance.now() + 3000;
    while (!shader.dispatch(edge / 32, edge / 4, edge / 2)) {
      if (performance.now() > deadline) throw Error('CLOUD_DETAIL_COMPILE_TIMEOUT');
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const result = await output.read(0, edge ** 3, new Uint8Array(edge ** 3));
    return new Uint8Array(result.buffer, result.byteOffset, result.byteLength);
  } finally {
    input.dispose();
    output.dispose();
  }
}
