# WebGPU and compute

The production Game exposes WebGL2, WebGPU and Auto. Auto currently uses the stable WebGL2 default. A WebGPU request tries a local packaged Babylon 9.37.1 backend with offline GLSL translators. The ground and ocean plugins keep the compatible GLSL material path. The factory retries with a fresh canvas on initialization failure. Runtime loss reloads the same selected world with the stable backend and exposes the reason.

On this machine a WebGPU device creation call succeeds with the Chromium SwiftShader software adapter. Rendering to the canvas loses the device, including in an independent raw WebGPU canvas clear. The Game fallback was observed. Full gameplay, visual equivalence, and performance on a WebGPU presentation device remain pending. On the compute-only WebGPU path, the production WGSL executed against the archived A07 seed. Six of 262,144 output texels differed by one unsigned 8-bit code from the CPU reference. Compute dispatch and asynchronous readback measured 54.7 ms after pipeline creation. The new code path is integrated into the Game WebGPU cloud system. Confirming its use during Game rendering requires an adapter with a working presentation surface.

[Compute correctness and timings](p239-evidence/compute/A07-64-cubed.json)

[S01 requested WebGPU, observed WebGL2 fallback](p239-evidence/webgpu/S01-fallback-webgl2.json) · [Fallback screenshot](p239-evidence/webgpu/S01-fallback-webgl2.jpg)
