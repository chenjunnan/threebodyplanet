"""Compare the production cloud compute WGSL with the CPU reference on a real WebGPU device."""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from hashlib import sha256
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tests"))

from test_m5b_browser import _live_server, sync_playwright  # noqa: E402

DISPATCH = """
async ({code, edge, grain}) => {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) throw Error('WEBGPU_ADAPTER_UNAVAILABLE');
  const device = await adapter.requestDevice();
  const {vendor, architecture, description, isFallbackAdapter} = adapter.info;
  const started = performance.now();
  const seed = device.createBuffer({
    size: grain.length * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  const result = device.createBuffer({
    size: edge ** 3, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const readback = device.createBuffer({
    size: edge ** 3, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  device.queue.writeBuffer(seed, 0, Float32Array.from(grain));
  const module = device.createShaderModule({code});
  const compilation = await module.getCompilationInfo();
  if (compilation.messages.some(message => message.type === 'error')) {
    throw Error(compilation.messages.map(message => message.message).join('; '));
  }
  const pipeline = await device.createComputePipelineAsync({
    layout: 'auto', compute: {module, entryPoint: 'main'},
  });
  const pipelineReady = performance.now();
  const group = device.createBindGroup({layout: pipeline.getBindGroupLayout(0), entries: [
    {binding: 0, resource: {buffer: seed}}, {binding: 1, resource: {buffer: result}},
  ]});
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline); pass.setBindGroup(0, group);
  pass.dispatchWorkgroups(edge / 32, edge / 4, edge / 2); pass.end();
  encoder.copyBufferToBuffer(result, 0, readback, 0, edge ** 3);
  device.queue.submit([encoder.finish()]);
  await readback.mapAsync(GPUMapMode.READ);
  const bytes = Array.from(new Uint8Array(readback.getMappedRange()));
  const complete = performance.now();
  readback.unmap(); readback.destroy(); result.destroy(); seed.destroy(); device.destroy();
  return {vendor, architecture, description, isFallbackAdapter,
    pipelineMs: pipelineReady - started, dispatchAndReadbackMs: complete - pipelineReady, bytes};
}
"""


def reference(edge, seed):
    return json.loads(subprocess.check_output([
        "node", "--input-type=module", "-e", """
        import {cloudGrain, buildCloudDetail} from './game/src/clouds/weather-atlas.ts';
        import {performance} from 'node:perf_hooks';
        const [edge, seed] = process.argv.slice(1).map(Number);
        const start = performance.now();
        const data = buildCloudDetail(edge, seed);
        console.log(JSON.stringify({grain: [...cloudGrain(seed)], bytes: [...data],
          cpuMs: performance.now() - start}));
        """, str(edge), str(seed),
    ], cwd=ROOT))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--edge", type=int, choices=(32, 64, 128), default=64)
    parser.add_argument("--seed", type=int, default=2308)
    parser.add_argument("--headless", action="store_true")
    parser.add_argument("--browser-arg", action="append", default=[])
    args = parser.parse_args()
    data = reference(args.edge, args.seed)
    code = (ROOT / "game/src/clouds/cloud-detail.wgsl").read_text()
    with _live_server() as base, sync_playwright() as api:
        browser = api.chromium.launch(headless=args.headless, args=args.browser_arg)
        page = browser.new_page()
        page.goto(base + "/game/")
        gpu = page.evaluate(DISPATCH, {"code": code, "edge": args.edge, "grain": data["grain"]})
        gpu["browserVersion"] = browser.version
        browser.close()
    actual, expected = bytes(gpu.pop("bytes")), bytes(data["bytes"])
    delta = [abs(a - b) for a, b in zip(actual, expected, strict=True)]
    report = {
        "edge": args.edge, "seed": args.seed, "source_sha256": sha256(code.encode()).hexdigest(),
        "gpu": gpu, "cpu_reference_ms": data["cpuMs"],
        "cpu_sha256": sha256(expected).hexdigest(), "gpu_sha256": sha256(actual).hexdigest(),
        "max_r8_code_difference": max(delta), "mean_r8_code_difference": sum(delta) / len(delta),
        "different_voxels": sum(value != 0 for value in delta),
    }
    args.output.write_text(json.dumps(report, indent=2) + "\n")
    if max(delta) > 1:
        raise ValueError("GPU cloud density differs from CPU reference by more than one R8 code")


if __name__ == "__main__":
    main()
