import { FresnelParameters } from '@babylonjs/core/Materials/fresnelParameters';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import type { Texture } from '@babylonjs/core/Materials/Textures/texture';
import type { Scene } from '@babylonjs/core/scene';
import type { MaterialProfile, SurfaceStyle } from './surface-material';
import type { LocalFrame, Vec3 } from './physics';
import type { AssetManager } from './art/asset-manager';
import { SurfaceLibrary } from './art/surface-library';

import { OceanWaves } from './ocean-waves';
import { CloudGroundShadow,type CloudShadowSource } from './clouds/ground-shadow';

export class TerrainAppearance {
  readonly surface:SurfaceLibrary;
  get ground(){return this.surface.ground}
  readonly water:StandardMaterial;
  readonly waves:OceanWaves;
  private readonly oceanShadow:CloudGroundShadow;
  private liquid=false;

  constructor(scene:Scene,assets:AssetManager,seed:number,gravity:number,private readonly profile?:MaterialProfile,textures=true,normalDetail=true){
    this.surface=new SurfaceLibrary(scene,assets,seed,true,textures,normalDetail);
    this.water=new StandardMaterial('coast-surface',scene,true);
    this.water.backFaceCulling=false;
    this.water.twoSidedLighting=true;
    this.water.maxSimultaneousLights=5;
    this.water.diffuseColor.set(.05,.24,.32);
    this.water.specularColor.set(.6,.78,.84);
    this.water.specularPower=56;
    // Glossy grazing term from the active optical sky, without a reflection pass.
    this.water.emissiveFresnelParameters = new FresnelParameters({
      leftColor:new Color3(.15,.32,.42),rightColor:new Color3(0,0,0),power:3,bias:.03,
    });
    this.waves=new OceanWaves(this.water,seed,gravity);
    this.oceanShadow=new CloudGroundShadow(this.water,false);
    this.setQuality(1.5);
  }

  setQuality(quality:number){
    void this.surface.quality(quality);
    this.waves.quality=quality;
  }
  frame(frame:LocalFrame){this.surface.frame(frame);this.waves.frame(frame);this.oceanShadow.frame=frame;}
  set cloudShadow(source:CloudShadowSource|null){this.surface.cloudShadow=source;this.oceanShadow.source=source;}

  update(style:SurfaceStyle){
    this.surface.style(style,this.profile);
    this.liquid=style.liquidWater>=style.ice;
    this.waves.liquid=this.liquid;
    this.water.diffuseColor.copyFrom(this.liquid?new Color3(.05,.22,.31):new Color3(.52,.70,.78));
    this.water.specularPower=this.liquid?72:120;
  }

  tick(dt:number,sky:Vec3,suns:OceanWaves['suns'],skyLut:Texture|null){
    this.waves.timeS+=dt;
    this.waves.sky=sky;this.waves.suns=suns;this.waves.skyLut=skyLut;
    this.water.emissiveColor.set(
      (sky[0]??0)*.17,(sky[1]??0)*.22,(sky[2]??0)*.28,
    );
  }

  dispose(){
    this.surface.dispose();this.water.dispose(false,false);
  }
}

/** Clip the displayed sea surface to the interpolated height contour. */
export function coastPolygon(points:readonly { xyz:[number,number,number]; depth:number }[]){
  const polygon: {xyz:[number,number,number];depth:number}[]=[];
  let a=points.at(-1)!;
  for(const b of points){
    if((a.depth>0)!==(b.depth>0)){
      const fraction=a.depth/(a.depth-b.depth);
      polygon.push({xyz:a.xyz.map((value,i)=>value+fraction*(b.xyz[i]!-value)) as
        [number,number,number],depth:0});
    }
    if(b.depth>0)polygon.push(b);
    a=b;
  }
  return polygon;
}
