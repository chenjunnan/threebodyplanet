import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import type { UniformBuffer } from '@babylonjs/core/Materials/uniformBuffer';
import type { Scene } from '@babylonjs/core/scene';
import type { LocalFrame, Vec3 } from '../physics';
import type { MaterialProfile, SurfaceStyle } from '../surface-material';
import { artURL, qualityName, type ArtQuality, type AssetManager, type MapKind } from './asset-manager';

const maps=['color','normal','orm'] as const;
const params=['p231Origin','p231East','p231Up','p231North','p231Style','p231View'] as const;
const definition=`
uniform sampler2D p231Color;
uniform sampler2D p231Normal;
uniform sampler2D p231ORM;
vec3 p231O;
float p231Hash(vec3 p) {return fract(sin(dot(floor(p),vec3(31.71,19.83,14.129)))*4375.15);}
vec2 p231Coord(vec2 position,float cell){
  vec2 square=vec2(mod(cell,4.0),floor(cell*.25));
  return (square+mix(vec2(.024),vec2(.976),fract(position)))*.25;
}
vec3 p231TileSample(sampler2D source,vec2 uv,float cell){
  // Derivatives from the unwrapped coordinates keep tile borders from sampling the atlas mip tail.
  return textureGrad(source,p231Coord(uv,cell),dFdx(uv)*.238,dFdy(uv)*.238).rgb;
}
vec3 p231AxisSample(sampler2D source,vec3 p,vec3 axis,float cell){
  vec3 a=abs(axis);
  vec3 smoothWeight=a*a;
  #ifdef P231_HIGH
    smoothWeight*=smoothWeight;
    smoothWeight/=max(1e-5,smoothWeight.x+smoothWeight.y+smoothWeight.z);
    return smoothWeight.x*p231TileSample(source,p.yz,cell) +
           smoothWeight.y*p231TileSample(source,p.xz,cell) +
           smoothWeight.z*p231TileSample(source,p.xy,cell);
  #else
    vec2 uv=a.y>a.x&&a.y>a.z?p.xz:(a.x>a.z?p.yz:p.xy);
    return p231TileSample(source,uv,cell);
  #endif
}`;
const render=`
  vec3 position=mod(p231Origin.xyz+vPositionW.x*p231East.xyz+vPositionW.y*p231Up.xyz+vPositionW.z*p231North.xyz,50000.0);
  vec3 axis=vec3(dot(vec3(p231East.x,p231Up.x,p231North.x),normalW),
                 dot(vec3(p231East.y,p231Up.y,p231North.y),normalW),
                 dot(vec3(p231East.z,p231Up.z,p231North.z),normalW));
  float viewMeters=length(vEyePosition.xyz-vPositionW);
  float micro=1.0-smoothstep(19.0,195.0,viewMeters);
  float steep=smoothstep(.08,.47,1.0-abs(normalW.y));
  float relief=smoothstep(-140.0,2400.0,p231View.x+vPositionW.y);
  float mottling=p231Hash(position*.014 + 0.1*sin(position*.023));
  float primary=p231Style.x;
  float secondary=steep>.49?(mottling>.47?5.0:6.0):(mottling>.55?4.0:3.0);
  float mixWeight=clamp(.27+steep*.43+relief*.10+(.5-mottling)*.19,0.0,.92);
  if(p231Style.y>.12){primary=7.0;secondary=8.0;mixWeight=clamp(.94-p231Style.y,0.0,.83);}
  if(p231Style.z>.04){secondary=9.0;mixWeight=max(.37,p231Style.z);}
  if(p231View.y>=0.0){primary=p231View.y;secondary=primary;mixWeight=0.0;}
  vec3 p=position*(.26 + .009*p231Style.w);
  p.y+=.12*sin(p.x*.22);
  vec3 albedo=p231AxisSample(p231Color,p,axis,primary);
  #ifdef P231_FULL
    albedo=mix(albedo,p231AxisSample(p231Color,p*.42,axis,secondary),mixWeight);
  #elif defined(P231_MEDIUM)
    albedo=mix(albedo,secondary==3.0?vec3(.62,.48,.32):albedo*.84,mixWeight*.44);
  #endif
  p231O=vec3(.97,.84,.02);
  #if defined(P231_HIGH) || defined(P231_MEDIUM)
  if (viewMeters < 135.0) {
    p231O=p231AxisSample(p231ORM,p,axis,primary);
    vec3 grain=p231AxisSample(p231Normal,p,axis,primary)*2.0-1.0;
    vec3 tangent=normalize(cross(normalW,abs(normalW.x)<.9?vec3(1.0,0.0,0.0):vec3(0.0,0.0,1.0)));
    normalW=normalize(normalW+micro*.37*(grain.x*tangent+grain.y*cross(normalW,tangent)));
  }
  #endif
  float big=.85+.15*sin(position.x*.038+sin(position.y*.021)) * cos(position.z*.015);
  vec3 grainAlbedo=toLinearSpace(albedo) * (1.48+micro*.33);
  surfaceAlbedo*=mix(vec3(.72*big),grainAlbedo,.72+micro*.28)*mix(.82,1.0,p231O.r);
`;
const fastRender=`
  vec3 p = (p231Origin.xyz + vPositionW.x*p231East.xyz +
    vPositionW.y*p231Up.xyz + vPositionW.z*p231North.xyz) * .23;
  vec3 weights = abs(p231Up.xyz);
  vec2 uv = weights.z >= max(weights.x, weights.y) ? p.xy :
    (weights.x >= weights.y ? p.yz : p.xz);
  float slot = p231Style.y > .12 ? 8.0 : (p231Style.z > .04 ? 9.0 : p231Style.x);
  vec2 eye = vEyePosition.xz-vPositionW.xz;
  float distanceSquared=dot(eye,eye);
  float lod=1.0+3.0*smoothstep(180.0,9400.0,distanceSquared);
  vec3 ground=textureLod(p231Color,p231Coord(uv,slot),lod).rgb;
  float grain=1.0-smoothstep(1800.0,96000.0,distanceSquared);
  float macro=.91+.09*abs(fract(uv.x*.13+uv.y*.11)*2.0-1.0);
  baseColor.rgb*=mix(vec3(.78),ground*1.30,grain*.72+.10)*macro;
`;

class GroundPlugin extends MaterialPluginBase {
  altitude=0;
  basis:[Vec3,Vec3,Vec3]=[[1,0,0],[0,1,0],[0,0,1]];
  anchor:Vec3=[0,0,0];
  style:[number,number,number,number]=[0,0,0,0];
  preview=-1;
  haze=0;
  active=false;
  quality:ArtQuality='medium';
  loaded:Partial<Record<MapKind,Texture>>={};
  constructor(material:PBRMaterial|StandardMaterial,private readonly placeholder:Texture,private readonly pbr:boolean){
    super(material,'P231Surface',220,{P231_ACTIVE:false,P231_HIGH:false,P231_MEDIUM:false,P231_FULL:false},true,true);
  }
  prepareDefines(defines:Record<string,unknown>){
    defines.P231_ACTIVE=this.active;defines.P231_HIGH=this.quality==='high';defines.P231_MEDIUM=this.quality==='medium';
    defines.P231_FULL=this.pbr&&this.quality!=='low';
  }
  getSamplers(samplers:string[]){samplers.push('p231Color','p231Normal','p231ORM')}
  getUniforms(){return {ubo:params.map(name=>({name,size:4,type:'vec4'})),
    fragment:params.map(name=>`uniform vec4 ${name};`).join('\n')}}
  bindForSubMesh(buffer:UniformBuffer){
    for(const [i,name] of ['p231East','p231Up','p231North'].entries())buffer.updateFloat4(name,...this.basis[i]!,0);
    buffer.updateFloat4('p231Origin',...this.anchor,0);
    buffer.updateFloat4('p231Style',...this.style);
    buffer.updateFloat4('p231View',this.altitude,this.preview,this.haze,0);
    buffer.setTexture('p231Color',this.loaded.color??this.placeholder);
    buffer.setTexture('p231Normal',this.loaded.normal??this.placeholder);
    buffer.setTexture('p231ORM',this.loaded.orm??this.placeholder);
  }
  getCustomCode(type:string){
    if(type!=='fragment')return null;
    const fog=`#if defined(P231_ACTIVE) && defined(FOG)
       float coldLayer=exp(-max(0.0,vPositionW.y-vEyePosition.y+25.0)*.0021);
       float nearAir=min(.30,p231View.z*6100.0)*coldLayer*smoothstep(500.0,19000.0,length(vPositionW-vEyePosition.xyz));
       ART_FOG_COLOR.rgb=mix(ART_FOG_COLOR.rgb,vFogColor,nearAir);
       #endif`;
    return {CUSTOM_FRAGMENT_DEFINITIONS:`#ifdef P231_ACTIVE\n${definition}\n#endif`,
      CUSTOM_FRAGMENT_BEFORE_LIGHTS:`#ifdef P231_ACTIVE\n${this.pbr?render:fastRender}\n#endif`,
      CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR:fog.replaceAll('ART_FOG_COLOR',this.pbr?'finalColor':'color'),
      ...(this.pbr?{CUSTOM_FRAGMENT_UPDATE_METALLICROUGHNESS:
        '#ifdef P231_ACTIVE\nmetallicRoughness=vec2(p231O.b,p231O.g);\n#endif'}:{})};
  }
}

export class SurfaceLibrary {
  readonly material:PBRMaterial;
  private readonly fast:StandardMaterial|null;
  private readonly placeholder:Texture;
  private readonly plugins:GroundPlugin[];
  private request=0;
  private disposed=false;
  private wanted:ArtQuality|null=null;
  private readonly localCache=new Map<ArtQuality,{textures:Partial<Record<MapKind,Texture>>;compressed:boolean;bytes:number}>();
  private pending:Promise<void>=Promise.resolve();
  private marker={quality:'base',format:'fallback',textureBytes:0};
  constructor(private readonly scene:Scene,private readonly assets:AssetManager,private readonly seed:number,landscape=false,private readonly textures=true){
    this.material=new PBRMaterial('multi-scale-regolith',scene);
    this.material.roughness=.87;this.material.metallic=0.;this.material.albedoColor.set(.59,.53,.47);
    this.material.backFaceCulling=false;this.material.twoSidedLighting=true;
    this.material.maxSimultaneousLights=5;this.material.directIntensity=.88;
    this.placeholder=RawTexture.CreateRGBTexture(new Uint8Array([220,220,220]),1,1,scene);
    this.plugins=[new GroundPlugin(this.material,this.placeholder,true)];
    this.fast=landscape?new StandardMaterial('regolith-limited-lighting',scene):null;
    if(this.fast){
      this.fast.backFaceCulling=false;this.fast.twoSidedLighting=true;this.fast.maxSimultaneousLights=5;
      this.fast.diffuseColor.set(.63,.56,.49);this.fast.specularColor.set(.012,.014,.016);this.fast.specularPower=29;
      this.plugins.push(new GroundPlugin(this.fast,this.placeholder,false));
    }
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
      this.marker={quality:q,format:data.compressed?'ktx2-basis':'png',textureBytes:data.bytes};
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
    const kinds=q==='low'||(q==='medium'&&this.fast)?maps.slice(0,1):maps;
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
    this.localCache.set(q,entry);return entry;
  }
  frame(frame:LocalFrame,altitude:number){
    const anchor=frame.originEcef.map(n=>n-Math.floor(n/50000)*50000) as Vec3;
    for(const plugin of this.plugins){plugin.basis=[frame.east,frame.up,frame.north];plugin.anchor=anchor;plugin.altitude=altitude}
  }
  style(style:SurfaceStyle,profile?:MaterialProfile){
    const iron=profile?.components?.find(entry=>entry.material_id==='iron_nickel')?.mass_fraction??0;
    const index=iron>.2?2:style.temperatureK!==null&&style.temperatureK>500?1:this.seed%3===0?4:0;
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
  atmosphere(density:number){for(const plugin of this.plugins)plugin.haze=density}
  sample(slot:number){for(const plugin of this.plugins)plugin.preview=slot;this.material.albedoColor.set(.92,.92,.92)}
  stats(){return this.marker}
  dispose(){
    this.disposed=true;
    for(const entry of this.localCache.values())for(const texture of Object.values(entry.textures))texture.dispose();
    this.localCache.clear();this.placeholder.dispose();this.material.dispose(false,false);this.fast?.dispose(false,false);
  }
}
