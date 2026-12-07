import { Material } from '@babylonjs/core/Materials/material';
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

export const SHORE_DEPTH_M=2.8;

export class TerrainAppearance {
  readonly surface:SurfaceLibrary;
  get ground(){return this.surface.ground}
  readonly water:StandardMaterial;
  readonly shore:StandardMaterial;
  readonly waves:OceanWaves;
  private readonly shoreWaves:OceanWaves;
  private readonly oceanShadows:CloudGroundShadow[];
  private liquid=false;

  constructor(scene:Scene,assets:AssetManager,seed:number,gravity:number,private readonly profile?:MaterialProfile,textures=true,normalDetail=true){
    this.surface=new SurfaceLibrary(scene,assets,seed,true,textures,normalDetail);
    const waterMaterial=(name:string)=>{
      const material=new StandardMaterial(name,scene,true);
      material.backFaceCulling=false;material.twoSidedLighting=true;
      material.maxSimultaneousLights=5;
      material.diffuseColor.set(.05,.24,.32);
      material.specularColor.set(.6,.78,.84);material.specularPower=56;
      material.emissiveFresnelParameters=new FresnelParameters({
        leftColor:new Color3(.15,.32,.42),rightColor:new Color3(0,0,0),power:3,bias:.03,
      });
      return material;
    };
    this.water=waterMaterial('ocean-surface');
    this.shore=waterMaterial('coast-surface');
    this.shore.transparencyMode=Material.MATERIAL_ALPHABLEND;
    this.waves=new OceanWaves(this.water,seed,gravity);
    this.shoreWaves=new OceanWaves(this.shore,seed,gravity,SHORE_DEPTH_M);
    this.oceanShadows=[new CloudGroundShadow(this.water,false),new CloudGroundShadow(this.shore,false)];
    this.setQuality(1.5);
  }

  setQuality(quality:number){
    void this.surface.quality(quality);
    this.waves.quality=this.shoreWaves.quality=quality;
  }
  frame(frame:LocalFrame){
    this.surface.frame(frame);this.waves.frame(frame);this.shoreWaves.frame(frame);
    for(const shadow of this.oceanShadows)shadow.frame=frame;
  }
  set cloudShadow(source:CloudShadowSource|null){
    this.surface.cloudShadow=source;
    for(const shadow of this.oceanShadows)shadow.source=source;
  }
  setOceanEffects(geometry:boolean,reflection:boolean){
    this.waves.geometry=this.shoreWaves.geometry=geometry;
    this.waves.reflection=this.shoreWaves.reflection=reflection;
  }

  update(style:SurfaceStyle){
    this.surface.style(style,this.profile);
    this.liquid=style.liquidWater>=style.ice;
    this.waves.liquid=this.shoreWaves.liquid=this.liquid;
    for(const material of [this.water,this.shore]){
      material.diffuseColor.set(...(this.liquid?[.05,.22,.31]:[.52,.70,.78]) as [number,number,number]);
      material.specularPower=this.liquid?72:120;
    }
  }

  tick(dt:number,sky:Vec3,suns:OceanWaves['suns'],skyLut:Texture|null,bounce:number){
    this.surface.reflectedLight(bounce);
    for(const waves of [this.waves,this.shoreWaves]){
      waves.timeS+=dt;waves.sky=sky;waves.suns=suns;waves.skyLut=skyLut;
    }
    for(const material of [this.water,this.shore]){
      material.emissiveColor.set(sky[0]*.17,sky[1]*.22,sky[2]*.28);
    }
  }

  dispose(){
    this.surface.dispose();this.water.dispose(false,false);this.shore.dispose(false,false);
  }
}

type CoastPoint={xyz:Vec3;depth:number};
/** Clip the displayed sea surface against a bathymetry contour. */
export function coastPolygon(points:readonly CoastPoint[],level=0,deep=true):CoastPoint[]{
  const polygon:CoastPoint[]=[];
  if(!points.length)return polygon;
  const inside=(depth:number)=>deep?depth>=level:depth<=level;
  let a=points.at(-1)!;
  for(const b of points){
    if(inside(a.depth)!==inside(b.depth)){
      const fraction=(a.depth-level)/(a.depth-b.depth);
      if(fraction>0&&fraction<1)polygon.push({
        xyz:a.xyz.map((value,i)=>value+fraction*(b.xyz[i]!-value)) as Vec3,depth:level,
      });
    }
    if(inside(b.depth))polygon.push(b);
    a=b;
  }
  return polygon;
}
