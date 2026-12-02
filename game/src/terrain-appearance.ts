import { FresnelParameters } from '@babylonjs/core/Materials/fresnelParameters';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import type { Scene } from '@babylonjs/core/scene';
import { surfacePalette, type MaterialProfile, type SurfaceStyle } from './surface-material';

const SIZE=64;
function tileTexture(scene:Scene,seed:number,waves:boolean,bump:boolean):RawTexture {
  const rgb=new Uint8Array(SIZE*SIZE*3);
  const phase=(seed%997)/997;
  const sample=(x:number,y:number)=>{
    const u=x/SIZE*Math.PI*2,v=y/SIZE*Math.PI*2;
    return waves ? Math.sin(u*2+v+phase)*.47+Math.sin(u-v*3)*.23+Math.cos(v*5+u)*.13 :
      Math.sin(u*7+Math.cos(v*3))*Math.sin(v*6+phase)*.4+
      Math.cos(u*3+v*2)*.23+Math.sin(u*11-v*9)*Math.sin(v*13+u*5)*.17;
  };
  for(let y=0;y<SIZE;y++)for(let x=0;x<SIZE;x++){
    const index=(y*SIZE+x)*3;
    if(bump){
      rgb[index]=128+(sample(x-1,y)-sample(x+1,y))*48;
      rgb[index+1]=128+(sample(x,y-1)-sample(x,y+1))*48;
      rgb[index+2]=250;
    }else{
      const value=202+sample(x,y)*54;
      rgb[index]=value;rgb[index+1]=value;rgb[index+2]=value;
    }
  }
  const texture=RawTexture.CreateRGBTexture(rgb,SIZE,SIZE,scene,true,false,Texture.TRILINEAR_SAMPLINGMODE);
  texture.wrapU=texture.wrapV=Texture.WRAP_ADDRESSMODE;
  return texture;
}

function fissureTexture(scene:Scene,seed:number):RawTexture {
  const rgb=new Uint8Array(SIZE*SIZE*3);
  const phase=(seed%251)/251*2*Math.PI;
  for(let y=0;y<SIZE;y++)for(let x=0;x<SIZE;x++){
    const u=x/SIZE*2*Math.PI,v=y/SIZE*2*Math.PI;
    const line=Math.abs(Math.sin(2*u+3*v+.8*Math.sin(3*u-v+phase)));
    const glow=Math.exp(-14*line)*(.65+.35*Math.cos(u-4*v+phase));
    const index=(y*SIZE+x)*3;
    rgb[index]=255*glow;rgb[index+1]=82*glow;rgb[index+2]=16*glow;
  }
  return RawTexture.CreateRGBTexture(rgb,SIZE,SIZE,scene,true,false,Texture.TRILINEAR_SAMPLINGMODE);
}

export class TerrainAppearance {
  readonly ground:StandardMaterial;
  readonly water:StandardMaterial;
  private readonly detail:RawTexture;
  private readonly normal:RawTexture;
  private readonly waves:RawTexture;
  private readonly fissures:RawTexture;
  private liquid=false;
  private quality=1.5;
  private molten=0;

  constructor(scene:Scene,seed:number,private readonly profile?:MaterialProfile){
    this.ground=new StandardMaterial('expedition-regolith',scene);
    this.ground.backFaceCulling=false;
    this.ground.twoSidedLighting=true;
    this.ground.maxSimultaneousLights=5;
    this.detail=tileTexture(scene,seed,false,false);
    this.normal=tileTexture(scene,seed,false,true);
    this.fissures=fissureTexture(scene,seed);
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
    this.waves=tileTexture(scene,seed,true,true);
    this.waves.uScale=this.waves.vScale=3;
    this.setQuality(1.5);
  }

  setQuality(quality:number){
    this.quality=quality;
    this.ground.diffuseTexture=quality===2?null:this.detail;
    this.ground.bumpTexture=quality===1?this.normal:null;
    this.water.bumpTexture=quality===2?null:this.waves;
    this.applyFissures();
  }

  private applyFissures(){
    this.ground.emissiveTexture=this.quality!==2&&this.molten>.05?this.fissures:null;
    this.fissures.level=.9*this.molten;
  }

  update(style:SurfaceStyle){
    const palette=surfacePalette(style,this.profile);
    this.ground.diffuseColor.set(...palette.diffuse);
    this.ground.emissiveColor.set(...palette.emissive).scaleInPlace(.35);
    this.molten=style.magma;
    this.applyFissures();
    this.ground.specularColor.set(.045+style.ice*.32,.06+style.ice*.34,.072+style.ice*.38);
    this.ground.specularPower=14+style.ice*54;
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
    this.ground.dispose(false,false);this.water.dispose(false,false);
    this.detail.dispose();this.normal.dispose();this.waves.dispose();this.fissures.dispose();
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
