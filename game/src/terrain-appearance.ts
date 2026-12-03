import { FresnelParameters } from '@babylonjs/core/Materials/fresnelParameters';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import type { Scene } from '@babylonjs/core/scene';
import type { MaterialProfile, SurfaceStyle } from './surface-material';
import type { LocalFrame } from './physics';
import type { AssetManager } from './art/asset-manager';
import { SurfaceLibrary } from './art/surface-library';

const SIZE=64;
function waterNormal(scene:Scene,seed:number):RawTexture {
  const rgb=new Uint8Array(SIZE*SIZE*3),phase=(seed%997)/997;
  const sample=(x:number,y:number)=>{
    const u=x/SIZE*Math.PI*2,v=y/SIZE*Math.PI*2;
    return Math.sin(u*2+v+phase)*.47+Math.sin(u-v*3)*.23+Math.cos(v*5+u)*.13;
  };
  for(let y=0;y<SIZE;y++)for(let x=0;x<SIZE;x++){
    const index=(y*SIZE+x)*3;
    rgb[index]=128+(sample(x-1,y)-sample(x+1,y))*48;
    rgb[index+1]=128+(sample(x,y-1)-sample(x,y+1))*48;
    rgb[index+2]=250;
  }
  return RawTexture.CreateRGBTexture(rgb,SIZE,SIZE,scene,true,false,Texture.TRILINEAR_SAMPLINGMODE);
}

export class TerrainAppearance {
  readonly surface:SurfaceLibrary;
  get ground(){return this.surface.ground}
  readonly water:StandardMaterial;
  private readonly waves:RawTexture;
  private liquid=false;

  constructor(scene:Scene,assets:AssetManager,seed:number,private readonly profile?:MaterialProfile,textures=true,normalDetail=true){
    this.surface=new SurfaceLibrary(scene,assets,seed,true,textures,normalDetail);
    this.water=new StandardMaterial('coast-surface',scene);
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
    this.waves=waterNormal(scene,seed);
    this.waves.uScale=this.waves.vScale=3;
    this.setQuality(1.5);
  }

  setQuality(quality:number){
    void this.surface.quality(quality);
    this.water.bumpTexture=quality===2?null:this.waves;
  }
  frame(frame:LocalFrame,altitude:number){this.surface.frame(frame,altitude)}

  update(style:SurfaceStyle){
    this.surface.style(style,this.profile);
    this.liquid=style.liquidWater>=style.ice;
    this.water.diffuseColor.copyFrom(this.liquid?new Color3(.05,.22,.31):new Color3(.52,.70,.78));
    this.water.specularPower=this.liquid?72:120;
  }

  tick(dt:number,sky:readonly number[]){
    if(this.liquid&&this.water.bumpTexture){
      this.waves.uOffset=(this.waves.uOffset+.019*dt)%1;
      this.waves.vOffset=(this.waves.vOffset+.012*dt)%1;
    }
    this.water.emissiveColor.set(
      (sky[0]??0)*.17,(sky[1]??0)*.22,(sky[2]??0)*.28,
    );
  }

  dispose(){
    this.surface.dispose();this.water.dispose(false,false);this.waves.dispose();
  }
}

/** Clip the displayed sea surface to the interpolated height contour. */
export function coastPolygon(points:readonly { xyz:[number,number,number]; depth:number }[]){
  const polygon: [number,number,number][]=[];
  let a=points.at(-1)!;
  for(const b of points){
    if((a.depth>0)!==(b.depth>0)){
      const fraction=a.depth/(a.depth-b.depth);
      polygon.push(a.xyz.map((value,i)=>value+fraction*(b.xyz[i]!-value)) as [number,number,number]);
    }
    if(b.depth>0)polygon.push(b.xyz);
    a=b;
  }
  return polygon;
}
