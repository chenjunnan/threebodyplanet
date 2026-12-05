import { Constants } from '@babylonjs/core/Engines/constants';
import { ImageProcessingConfiguration } from '@babylonjs/core/Materials/imageProcessingConfiguration';
import { ImageProcessingPostProcess } from '@babylonjs/core/PostProcesses/imageProcessingPostProcess';
import type { Camera } from '@babylonjs/core/Cameras/camera';
import type { Scene } from '@babylonjs/core/scene';

/** A local-camera half-float target and a single scene display transform. */
export class LinearSceneOutput {
  private pass: ImageProcessingPostProcess | null = null;
  private attached=false;
  private chosenExposure=1;

  constructor(private readonly scene:Scene, private readonly camera:Camera) {}

  update(enabled:boolean, dt=0, average=0, auto=false){
    const engine=this.scene.getEngine();
    const caps=engine.getCaps();
    const config=this.scene.imageProcessingConfiguration;
    const active=enabled&&caps.textureHalfFloatRender&&caps.textureHalfFloatLinearFiltering;
    if(active!==this.attached){
      if(active){
        if(!this.pass)this.pass=new ImageProcessingPostProcess('linear-scene-display',1,null,
          Constants.TEXTURE_BILINEAR_SAMPLINGMODE,engine,false,Constants.TEXTURETYPE_HALF_FLOAT,config);
        this.pass.fromLinearSpace=true;
        this.camera.attachPostProcess(this.pass);
      }else if(this.pass)this.camera.detachPostProcess(this.pass);
      config.applyByPostProcess=active;
      config.toneMappingEnabled=active;
      config.toneMappingType=ImageProcessingConfiguration.TONEMAPPING_KHR_PBR_NEUTRAL;
      this.attached=active;
    }
    if(active){
      // Adapt from the diffuse hemispheric source, never from objects passing
      // through the viewport. Fixed exposure is the default for comparisons.
      const target=auto?Math.max(.65,Math.min(1.7,.95/Math.sqrt(.35+average))):1;
      this.chosenExposure=auto?this.chosenExposure+(target-this.chosenExposure)*
        -Math.expm1(-dt/1.8):target;
      config.exposure=this.chosenExposure;
    }else if(config.exposure!==1)config.exposure=1;
    return active;
  }

  get state(){
    return {target:this.attached?'rgba16f':'default',exposure:this.attached?this.chosenExposure:null,
      toneMapping:this.attached?'KHR_PBR_NEUTRAL':'material_or_legacy'};
  }
}
