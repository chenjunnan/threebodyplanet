import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import type { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import type { Scene } from '@babylonjs/core/scene';

/** Bounded contact-shadow decals for the suit, one per optically visible star. */
export class ShadowProxies {
  private readonly decals;
  constructor(scene:Scene){
    const width=32,rgba=new Uint8Array(width*width*4);
    for(let y=0;y<width;y++)for(let x=0;x<width;x++){
      const radius=Math.hypot((x+.5)*2/width-1,(y+.5)*2/width-1);
      rgba[(y*width+x)*4+3]=Math.min(1,Math.max(0,(1-radius)*3))*255;
    }
    const penumbra=RawTexture.CreateRGBATexture(rgba,width,width,scene,false,false);
    penumbra.hasAlpha=true;
    this.decals=Array.from({length:3},(_,i)=>{
      const mesh=MeshBuilder.CreateDisc('stellar-contact-shadow-'+i,{radius:.6,tessellation:16},scene);
      const material=new StandardMaterial('stellar-shadow-'+i,scene);
      material.disableLighting=true;material.backFaceCulling=false;
      material.diffuseColor.set(0,0,0);material.emissiveColor.set(0,0,0);
      material.opacityTexture=penumbra;
      mesh.material=material;mesh.isPickable=false;mesh.isVisible=false;
      return {mesh,material};
    });
  }

  update(player:Vector3,height:number,lights:readonly DirectionalLight[],quality:number,
    floor:(x:number,z:number)=>number){
    let brightest=0;
    for(let i=1;i<lights.length;i++)if(lights[i]!.intensity>lights[brightest]!.intensity)brightest=i;
    for(const [i,{mesh,material}] of this.decals.entries()){
      const star=lights[i]!;
      const allowed=quality!==2||i===brightest;
      mesh.isVisible=allowed&&star.intensity>.002&&star.direction.y<-.04&&height<6;
      if(!mesh.isVisible)continue;
      const stretch=Math.min(7,(height+.9)/Math.max(.12,-star.direction.y));
      const dx=star.direction.x*stretch,dz=star.direction.z*stretch;
      const x=player.x+.55*dx,z=player.z+.55*dz;
      const y=floor(x,z);
      mesh.position.set(x,y+.045,z);
      mesh.rotation.set(Math.PI/2,Math.atan2(dx,dz),0);
      mesh.scaling.set(.68, Math.max(.7,stretch*.94), 1);
      material.alpha=Math.min(.40,star.intensity*.28)/(1+height*.26);
    }
  }
}
