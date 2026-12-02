import { DefaultRenderingPipeline } from '@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/defaultRenderingPipeline';
import type { Scene } from '@babylonjs/core/scene';
import type { Camera } from '@babylonjs/core/Cameras/camera';

export function cinematicPass(scene:Scene,camera:Camera){
  const pipeline=new DefaultRenderingPipeline('cinematic-art',true,scene,[camera]);
  pipeline.bloomThreshold=.86;pipeline.bloomWeight=.14;pipeline.bloomKernel=32;
  pipeline.bloomScale=.35;pipeline.fxaaEnabled=true;pipeline.bloomEnabled=true;
  // The P1.2 disk and sky are already display-encoded.
  pipeline.imageProcessingEnabled=false;
  return pipeline;
}
