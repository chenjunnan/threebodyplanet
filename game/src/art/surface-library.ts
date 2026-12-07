import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { Material } from '@babylonjs/core/Materials/material';
import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import type { UniformBuffer } from '@babylonjs/core/Materials/uniformBuffer';
import type { Scene } from '@babylonjs/core/scene';
import type { LocalFrame, Vec3 } from '../physics';
import type { MaterialProfile, SurfaceStyle } from '../surface-material';
import { artURL, qualityName, type ArtQuality, type AssetManager, type MapKind } from './asset-manager';

import { surfaceDefinitions, surfaceFragment } from './surface-shader';
import {CloudGroundShadow,type CloudShadowSource} from '../clouds/ground-shadow';
import {SurfaceFogMaterial} from './surface-fog-material';
import type {SurfaceFogState} from '../surface-fog';

const maps=['color','normal','orm'] as const;
const params=['p231Origin','p231East','p231Up','p231North','p231Style','p231View','p236Radial'] as const;
class GroundPlugin extends MaterialPluginBase {
  basis:[Vec3,Vec3,Vec3]=[[1,0,0],[0,1,0],[0,0,1]];
  anchor:Vec3=[0,0,0];
  radial:Vec3=[0,0,0];
  style:[number,number,number,number]=[0,0,0,0];
  preview=-1;
  haze=0;
  reflectedLight=0;
  fracture=0;
  active=false;
  normalDetail=true;
  quality:ArtQuality='medium';
  loaded:Partial<Record<MapKind,Texture>>={};
  constructor(material:PBRMaterial|StandardMaterial,private readonly placeholder:Texture,private readonly pbr:boolean){
    super(material,'P231Surface',220,{P231_ACTIVE:false,P231_HIGH:false,P235_NEAR_NORMAL:false,P236_GEOLOGY:false},true,true);
  }
  prepareDefines(defines:Record<string,unknown>){
    defines.P231_ACTIVE=this.active;
    defines.P236_GEOLOGY=this.fracture>0;
    defines.P231_HIGH=this.pbr&&this.quality==='high'&&!!this.loaded.normal&&!!this.loaded.orm;
    defines.P235_NEAR_NORMAL=this.normalDetail&&this.quality==='medium'&&!!this.loaded.normal;
  }
  getSamplers(samplers:string[]){samplers.push('p231Color','p231Normal','p231ORM')}
  getUniforms(){return {ubo:params.map(name=>({name,size:4,type:'vec4'})),
    fragment:params.map(name=>`uniform vec4 ${name};`).join('\n')}}
  bindForSubMesh(buffer:UniformBuffer){
    for(const [i,name] of ['p231East','p231Up','p231North'].entries())buffer.updateFloat4(name,...this.basis[i]!,0);
    buffer.updateFloat4('p231Origin',...this.anchor,0);
    buffer.updateFloat4('p236Radial',...this.radial,0);
    buffer.updateFloat4('p231Style',...this.style);
    buffer.updateFloat4('p231View',this.fracture,this.preview,this.haze,this.reflectedLight);
    buffer.setTexture('p231Color',this.loaded.color??this.placeholder);
    buffer.setTexture('p231Normal',this.loaded.normal??this.placeholder);
    buffer.setTexture('p231ORM',this.loaded.orm??this.placeholder);
  }
  getCustomCode(type:string){
    if(type!=='fragment')return null;
    const fog=`#if defined(P231_ACTIVE) && defined(FOG)
       float coldLayer=exp(-max(0.0,vPositionW.y-vEyePosition.y+25.0)*.0021);
       float nearAir=min(.32,p231View.z*5600.0)*coldLayer*smoothstep(400.0,14000.0,length(vPositionW-vEyePosition.xyz));
       ART_FOG_COLOR.rgb=mix(ART_FOG_COLOR.rgb,vFogColor,nearAir);
       #endif`;
    const reflected=`#ifdef P231_ACTIVE
       // A bounded diffuse bounce retains the terrain colour in shadow at any LOD.
       float diffuseBounce=p231View.w*mix(.53,1.0,smoothstep(18.0,185.0,length(vPositionW-vEyePosition.xyz)));
       ART_COLOR.rgb=max(ART_COLOR.rgb,ART_ALBEDO*ART_BOUNCE);
       #endif`;
    return {[this.pbr?'CUSTOM_FRAGMENT_BEFORE_FINALCOLORCOMPOSITION':'CUSTOM_FRAGMENT_BEFORE_FOG']:
      reflected.replaceAll('ART_COLOR',this.pbr?'finalDiffuse':'color')
       .replace('ART_ALBEDO',this.pbr?'surfaceAlbedo':'baseColor.rgb')
       .replace('ART_BOUNCE',this.pbr?'diffuseBounce':'toGammaSpace(vec3(diffuseBounce))'),
      CUSTOM_FRAGMENT_DEFINITIONS:`#ifdef P231_ACTIVE\n${surfaceDefinitions}\n#endif`,
      CUSTOM_FRAGMENT_BEFORE_LIGHTS:`#ifdef P231_ACTIVE\n${surfaceFragment(this.pbr)}\n#endif`,
      CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR:fog.replaceAll('ART_FOG_COLOR',this.pbr?'finalColor':'color'),
      ...(this.pbr?{CUSTOM_FRAGMENT_UPDATE_METALLICROUGHNESS:
        '#ifdef P231_ACTIVE\nmetallicRoughness=vec2(p235SurfaceOrm.b,p235SurfaceOrm.g);\n#endif'}:{})};
  }
}

export class SurfaceLibrary {
  readonly material:PBRMaterial;
  private readonly fast:StandardMaterial|null;
  private readonly placeholder:Texture;
  private readonly plugins:GroundPlugin[];
  private readonly cloudShadows:CloudGroundShadow[];
  private readonly fogMaterials:SurfaceFogMaterial[];
  private request=0;
  private disposed=false;
  private wanted:ArtQuality|null=null;
  private readonly localCache=new Map<ArtQuality,{textures:Partial<Record<MapKind,Texture>>;compressed:boolean;bytes:number}>();
  private pending:Promise<void>=Promise.resolve();
  private marker={quality:'base',format:'fallback',textureBytes:0,normalDetail:false};
  constructor(private readonly scene:Scene,private readonly assets:AssetManager,private readonly seed:number,landscape=false,private readonly textures=true,private readonly normalDetail=true){
    this.material=new PBRMaterial('multi-scale-regolith',scene,true);
    this.material.roughness=.87;this.material.metallic=0.;this.material.albedoColor.set(.59,.53,.47);
    this.material.backFaceCulling=false;
    this.material.transparencyMode=Material.MATERIAL_OPAQUE;
    this.material.maxSimultaneousLights=5;this.material.directIntensity=.88;
    this.placeholder=RawTexture.CreateRGBATexture(new Uint8Array([220,220,220,255]),1,1,scene);
    this.plugins=[new GroundPlugin(this.material,this.placeholder,true)];
    this.cloudShadows=landscape?[new CloudGroundShadow(this.material,true)]:[];
    this.fogMaterials=landscape?[new SurfaceFogMaterial(this.material,true)]:[];
    this.fast=landscape?new StandardMaterial('regolith-limited-lighting',scene,true):null;
    if(this.fast){
      this.fast.backFaceCulling=false;this.fast.transparencyMode=Material.MATERIAL_OPAQUE;this.fast.maxSimultaneousLights=5;
      this.fast.diffuseColor.set(.63,.56,.49);this.fast.specularColor.set(.012,.014,.016);this.fast.specularPower=29;
      this.plugins.push(new GroundPlugin(this.fast,this.placeholder,false));
      this.cloudShadows.push(new CloudGroundShadow(this.fast,false));
      this.fogMaterials.push(new SurfaceFogMaterial(this.fast,false));
    }
    for(const plugin of this.plugins)plugin.normalDetail=this.normalDetail;
  }
  get ground(){return this.wanted==='high'||!this.fast?this.material:this.fast}
  quality(scaling:number){
    const q=qualityName(scaling);
    if(this.wanted===q)return this.pending;
    this.wanted=q;
    if(!this.textures)return this.pending;
    const token=++this.request;
    this.pending=this.load(q).then(data=>{
      if(this.disposed||token!==this.request||!data)return;
      for(const plugin of this.plugins){
        plugin.loaded=data.textures;plugin.quality=q;plugin.active=true;plugin.markAllDefinesAsDirty();
      }
      this.marker={quality:q,format:data.compressed?'ktx2-basis':'png',textureBytes:data.bytes,normalDetail:!!data.textures.normal};
      // Keep the active tier and one optional fallback tier, so repeated settings changes are bounded.
      for(const [key,value] of this.localCache)if(key!==q&&key!=='low'){
        for(const texture of Object.values(value.textures))texture.dispose();this.localCache.delete(key);
      }
    });
    return this.pending;
  }
  private async load(q:ArtQuality){
    const cached=this.localCache.get(q);if(cached)return cached;
    const atlas=(await this.assets.catalog).get('surface-atlas');
    if(this.disposed||!atlas||atlas.asset_type!=='materials')return null;
    const result:Partial<Record<MapKind,Texture>>={};let compressed=true, bytes=0;
    const kinds=q==='high'?maps:maps.slice(0,q==='medium'&&this.normalDetail?2:1);
    try{
      const {registerKtx}=await import('./ktx');registerKtx(this.scene.getEngine());
    }catch{compressed=false}
    for(const kind of kinds){
      const selected=atlas.lod_levels[q].maps[kind].ktx2;
      const fallback=atlas.lod_levels.low.maps[kind].png;
      const load=(path:string)=>new Promise<Texture|null>(resolve=>{
        const texture=new Texture(artURL(path),this.scene,false,false,Texture.TRILINEAR_SAMPLINGMODE,
          ()=>resolve(texture),()=>{texture.dispose();resolve(null)});
        texture.gammaSpace=false;texture.wrapU=texture.wrapV=Texture.CLAMP_ADDRESSMODE;
      });
      const packed=compressed?await load(selected.runtime_path):null;
      const texture=packed??await load(fallback.runtime_path);
      if(texture){result[kind]=texture;bytes+=(packed?selected:fallback).file_size_bytes}
      if(!packed)compressed=false;
    }
    const entry={textures:result,compressed,bytes};
    if(this.disposed||!result.color){for(const texture of Object.values(result))texture.dispose();return null}
    const existing=this.localCache.get(q);
    if(existing){
      for(const texture of Object.values(result))texture.dispose();
      return existing;
    }
    this.localCache.set(q,entry);return entry;
  }
  frame(frame:LocalFrame){
    const anchor=frame.originEcef.map(n=>n-Math.round(n/65536)*65536) as Vec3;
    for(const plugin of this.plugins){
      plugin.basis=[frame.east,frame.up,frame.north];plugin.anchor=anchor;plugin.radial=frame.originEcef;
    }
    for(const plugin of this.cloudShadows)plugin.frame=frame;
  }
  set cloudShadow(source:CloudShadowSource|null){for(const plugin of this.cloudShadows)plugin.source=source;}
  style(style:SurfaceStyle,profile?:MaterialProfile){
    const iron=profile?.components?.find(entry=>entry.material_id==='iron_nickel')?.mass_fraction??0;
    const index=iron>.2?2:style.temperatureK!==null&&style.temperatureK>500?1:this.seed%3===0?4:3;
    for(const plugin of this.plugins)plugin.style=[index,style.ice,style.magma,this.seed%13];
    this.material.albedoColor.set(.74,.69,.65).scaleInPlace(1-.32*style.liquidWater);
    this.material.emissiveColor.set(.36*style.magma,.056*style.magma,.012*style.magma);
    this.fast?.diffuseColor.set(.81,.74,.69).scaleInPlace(1-.29*style.liquidWater);
    this.fast?.emissiveColor.copyFrom(this.material.emissiveColor).scaleInPlace(.55);
    if(this.fast){
      this.fast.specularPower=29+style.ice*48;
      this.fast.specularColor.set(.012+style.ice*.09,.014+style.ice*.11,.016+style.ice*.12);
    }
  }
  geology(fracture:number){
    for(const plugin of this.plugins){
      if(plugin.fracture===fracture)continue;
      plugin.fracture=fracture;
      plugin.markAllDefinesAsDirty();
    }
  }
  setGroundFog(state:SurfaceFogState,groundY:number){
    for(const material of this.fogMaterials){material.state=state;material.groundY=groundY;}
  }
  reflectedLight(strength:number){for(const plugin of this.plugins)plugin.reflectedLight=strength;}
  atmosphere(density:number){for(const plugin of this.plugins)plugin.haze=density}
  sample(slot:number){for(const plugin of this.plugins)plugin.preview=slot;this.material.albedoColor.set(.92,.92,.92)}
  stats(){return this.marker}
  dispose(){
    this.disposed=true;
    for(const entry of this.localCache.values())for(const texture of Object.values(entry.textures))texture.dispose();
    this.localCache.clear();this.placeholder.dispose();this.material.dispose(false,false);this.fast?.dispose(false,false);
  }
}
