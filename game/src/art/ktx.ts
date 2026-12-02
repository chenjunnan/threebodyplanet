import { KhronosTextureContainer2 } from '@babylonjs/core/Misc/khronosTextureContainer2';
import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine';
import * as decoder from '@babylonjs/ktx2decoder';
import astc from '@babylonjs/ktx2decoder/wasm/uastc_astc.wasm?url';
import bc7 from '@babylonjs/ktx2decoder/wasm/uastc_bc7.wasm?url';
import rgba from '@babylonjs/ktx2decoder/wasm/uastc_rgba8_unorm_v2.wasm?url';
import rgbaSrgb from '@babylonjs/ktx2decoder/wasm/uastc_rgba8_srgb_v2.wasm?url';
import zstd from '@babylonjs/ktx2decoder/wasm/zstddec.wasm?url';

let registered=false;
export function registerKtx(engine:AbstractEngine){
  if(registered)return;
  registered=true;
  const local=(path:string)=>new URL(path,location.href).href;
  decoder.LiteTranscoder_UASTC_ASTC.WasmModuleURL=local(astc);
  decoder.LiteTranscoder_UASTC_BC7.WasmModuleURL=local(bc7);
  decoder.LiteTranscoder_UASTC_RGBA_UNORM.WasmModuleURL=local(rgba);
  decoder.LiteTranscoder_UASTC_RGBA_SRGB.WasmModuleURL=local(rgbaSrgb);
  decoder.ZSTDDecoder.WasmModuleURL=local(zstd);
  KhronosTextureContainer2.DefaultNumWorkers=0;
  KhronosTextureContainer2.DefaultDecoderOptions.useRGBAIfASTCBC7NotAvailableWhenUASTC=true;
  KhronosTextureContainer2.DefaultDecoderOptions.bypassTranscoders=['MSCTranscoder'];
  new KhronosTextureContainer2(engine,{numWorkers:0,binariesAndModulesContainer:{jsDecoderModule:decoder}});
}
