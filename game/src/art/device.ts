import { Color3 } from '@babylonjs/core/Maths/math.color';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { ArtLease } from './asset-manager';

export interface DeviceVisualState {
  powered:boolean;active:boolean;operational:boolean;damageRatio:number;dustRatio:number;
  frostRatio:number;wetnessRatio:number;energyRatio:number;
}
export const nominalDevice:DeviceVisualState={powered:true,active:false,operational:true,
  damageRatio:0,dustRatio:.12,frostRatio:0,wetnessRatio:0,energyRatio:1};
const clamp=(x:number)=>Math.max(0,Math.min(1,x));

export class DeviceVisual {
  private readonly materials=new Map<PBRMaterial,{albedo:Color3;emission:Color3;roughness:number}>();
  private key='';
  private running=false;
  private readonly paint=new Color3();
  private readonly dust=new Color3(.34,.29,.24);
  private readonly frost=new Color3(.61,.77,.85);
  constructor(readonly lease:ArtLease){
    for(const node of lease.entries.rootNodes)for(const mesh of (node as TransformNode).getChildMeshes()){
      const material=mesh.material;
      if(material instanceof PBRMaterial&&!this.materials.has(material)){
        this.materials.set(material,{albedo:material.albedoColor.clone(),emission:material.emissiveColor.clone(),
          roughness:material.roughness??.7});
      }
    }
  }
  update(state:DeviceVisualState,allowMotion=true){
    const key=[+state.powered,+state.active,+state.operational,+allowMotion,...[
      state.damageRatio,state.dustRatio,state.frostRatio,state.wetnessRatio,state.energyRatio,
    ].map(value=>Math.round(clamp(value)*100))].join('/');
    if(this.key===key)return;
    this.key=key;
    const run=allowMotion&&state.powered&&state.operational&&state.active;
    if(run!==this.running){
      this.running=run;
      for(const animation of this.lease.entries.animationGroups){
        if(run)animation.start(true);
        else{animation.reset();animation.stop()}
      }
    }
    for(const [material,base] of this.materials){
      Color3.LerpToRef(base.albedo,this.dust,clamp(state.dustRatio)*.62,this.paint);
      Color3.LerpToRef(this.paint,this.frost,clamp(state.frostRatio)*.65,material.albedoColor);
      material.albedoColor.scaleInPlace(1-.42*clamp(state.damageRatio));
      material.emissiveColor.copyFrom(base.emission).scaleInPlace(state.powered&&state.operational?
        (.5+(state.active?.7:0))*clamp(state.energyRatio):0);
      const accent=Math.max(0,base.albedo.r-base.albedo.b);
      const mean=(material.albedoColor.r+material.albedoColor.g+material.albedoColor.b)/3;
      Color3.LerpToRef(material.albedoColor,new Color3(mean,mean,mean),
        .11+.23*accent*clamp(state.dustRatio+.35),material.albedoColor);
      material.roughness=clamp(base.roughness+state.dustRatio*.18+state.damageRatio*.14-state.wetnessRatio*.38);
    }
  }
  get animating(){return this.running&&this.lease.entries.animationGroups.length>0}
  dispose(){this.lease.release()}
}
