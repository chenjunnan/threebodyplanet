import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase';
import type { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { UniformBuffer } from '@babylonjs/core/Materials/uniformBuffer';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import type { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { SKY_WHITE } from './spectral-sky-view';
import { dot, localFrame, type LocalFrame, type Vec3 } from './physics';
import type {SurfaceDynamics} from './api';
import {OFFSHORE_WAVE_DEPTH_M,SHORE_DEPTH_M} from './coast-contact';

const TAU=2*Math.PI;
const bands=Array.from({length:16},(_,i)=>i);
const names=bands.map(i=>`oceanWave${i}`);
const spectra=['oceanSpectrum0','oceanSpectrum1','oceanSpectrum2','oceanSpectrum3'];
const sunDirections=['oceanSun0','oceanSun1','oceanSun2'];
const sunColors=['oceanTint0','oceanTint1','oceanTint2'];
const fragment=bands.map(i=>`
  if(oceanParams.x>${i}.5){
    vec3 k=${names[i]}.xyz;
    float phase=dot(vPositionW,k)+${names[i]}.w;
    float footprint=length(vec2(dot(dFdx(vPositionW),k),dot(dFdy(vPositionW),k)));
    gradient+=k*cos(phase)*${spectra[i>>2]}[${i%4}]*(1.-smoothstep(.45,2.8,footprint));
  }`).join('\n');

interface Wave {
  fixed:Vec3;local:Vec3;amplitude:number;omega:number;phase:number;
  target:Vec3;wantedAmplitude:number;wantedOmega:number;
}

export class WaveField {
  private readonly waves:Wave[];
  private basis:LocalFrame|null=null;
  private source:SurfaceDynamics|null=null;
  rmsHeightM=0;
  constructor(seed:number){
    const spin=(seed>>>0)*.00176;
    this.waves=bands.map(i=>({fixed:[0,0,0],local:[0,0,0],phase:(spin+i*2.399963)%TAU,
      amplitude:0,omega:0,target:[0,0,0],wantedAmplitude:0,wantedOmega:0}));
  }
  setSource(source:SurfaceDynamics|null){
    this.source=source;
    const lat=source?.latitude_deg,lon=source?.longitude_deg;
    const local=source?.quality==='PARAMETERIZED_DISPLAY'&&lat!==undefined&&lon!==undefined&&
      Number.isFinite(lat)&&Number.isFinite(lon)?localFrame(lat,lon,1,0):null;
    for(const [i,wave] of this.waves.entries()){
      const band=source?.bands[i];
      if(!local||!band||!Object.values(band).every(Number.isFinite)||
        band.amplitude_m<0||band.wavelength_m<=0||band.angular_frequency_rad_s<=0){
        wave.wantedAmplitude=0;
        continue;
      }
      wave.target=local.east.map((value,j)=>
        TAU/band.wavelength_m*(value*band.east+local.north[j]!*band.north)) as Vec3;
      wave.wantedAmplitude=band.amplitude_m;
      wave.wantedOmega=band.angular_frequency_rad_s;
      if(wave.amplitude<1e-6){wave.fixed=wave.target;wave.omega=wave.wantedOmega}
    }
  }
  frame(frame:LocalFrame){
    const previous=this.basis;
    if(previous){
      const delta=frame.originEcef.map((value,i)=>value-previous.originEcef[i]!) as Vec3;
      for(const wave of this.waves)wave.phase=(wave.phase+dot(wave.fixed,delta))%TAU;
    }
    this.basis=frame;
  }
  tick(dt:number){
    const basis=this.basis;
    if(!basis)return;
    const weight=-Math.expm1(-dt/1.25);
    let variance=0;
    for(const wave of this.waves){
      wave.amplitude+=(wave.wantedAmplitude-wave.amplitude)*weight;
      if(wave.amplitude<1e-7&&wave.wantedAmplitude===0){wave.amplitude=0;continue}
      wave.omega+=(wave.wantedOmega-wave.omega)*weight;
      wave.fixed=wave.fixed.map((value,j)=>value+(wave.target[j]!-value)*weight) as Vec3;
      wave.local=[dot(wave.fixed,basis.east),dot(wave.fixed,basis.up),dot(wave.fixed,basis.north)];
      wave.phase=(wave.phase-wave.omega*dt)%TAU;
      variance+=wave.amplitude**2/2;
    }
    this.rmsHeightM=Math.sqrt(variance);
  }
  get diagnostics(){
    return {quality:this.source?.quality??'UNAVAILABLE',reason:this.source?.reason??null,
      sha256:this.source?.dynamics_sha256??null,sourceTimeS:this.source?.source.t_s??null,
      windStressPa:this.source?.wind_stress_pa??null,fetchM:this.source?.fetch_sampled_m??null,
      windDurationS:this.source?.wind_duration_s??null,
      rmsHeightM:this.rmsHeightM};
  }
  state(index:number){return this.waves[index]!}
}

/** Display waves in a fixed planetary frame so tile boundaries and rebases agree. */
export class OceanWaves extends MaterialPluginBase {
  geometry=true;
  reflection=true;
  liquid=false;
  quality=1.5;
  sky:Vec3=[0,0,0];
  skyLut:Texture|null=null;
  suns:readonly {direction:Vec3;color:Vec3}[]=[];
  private readonly blank:RawTexture;
  constructor(material:StandardMaterial,private readonly field:WaveField,private readonly shoreDepth=0){
    super(material,'OceanWaves',210,{},true,true);
    this.blank=RawTexture.CreateRGBATexture(new Uint8Array(4),1,1,material.getScene(),false);
  }
  get bandCount(){return this.quality>=2?4:this.quality>1?8:this.quality>=1?12:16}
  getUniforms(){
    const uniforms=['oceanParams','oceanSky','oceanEye','oceanShore',...names,...spectra,...sunDirections,...sunColors];
    return {ubo:uniforms.map(name=>({name,size:4,type:'vec4'})),
      vertex:['oceanParams','oceanEye',...names.slice(0,2),spectra[0]!].map(name=>
        `uniform vec4 ${name};`).join('\n'),
      fragment:uniforms.map(name=>`uniform vec4 ${name};`).join('\n')};
  }
  getAttributes(attributes:string[]){attributes.push('oceanDepthSpacing')}
  getSamplers(samplers:string[]){samplers.push('oceanSkyLut')}
  bindForSubMesh(buffer:UniformBuffer){
    const eye=this._material.getScene().activeCamera?.globalPosition;
    const energy=this.field.rmsHeightM;
    buffer.updateFloat4('oceanParams',this.liquid&&energy>1e-6?this.bandCount:0,this.skyLut?1:0,SKY_WHITE,Number(this.geometry));
    buffer.updateFloat4('oceanEye',eye?.x??0,eye?.y??0,eye?.z??0,0);
    buffer.updateFloat4('oceanShore',this.shoreDepth,this.field.state(1).phase,
      Math.min(1,energy/.12),Number(this.liquid));
    buffer.setTexture('oceanSkyLut',this.skyLut??this.blank);
    buffer.updateFloat4('oceanSky',...this.sky,Number(this.reflection));
    for(const [i,name] of sunDirections.entries()){
      buffer.updateFloat4(name,...(this.suns[i]?.direction??[0,0,0]),0);
      buffer.updateFloat4(sunColors[i]!,...(this.suns[i]?.color??[0,0,0]),0);
    }
    for(const [i,name] of names.entries()){
      const wave=this.field.state(i);
      buffer.updateFloat4(name,...wave.local,wave.phase);
    }
    for(const [i,name] of spectra.entries()){
      const at=i*4;
      buffer.updateFloat4(name,this.field.state(at).amplitude,this.field.state(at+1).amplitude,
        this.field.state(at+2).amplitude,this.field.state(at+3).amplitude);
    }
  }
  getCustomCode(type:string):Record<string,string>|null{
    if(type==='vertex')return {
      CUSTOM_VERTEX_DEFINITIONS:'attribute vec3 oceanDepthSpacing; varying vec2 oceanContact;',
      CUSTOM_VERTEX_UPDATE_WORLDPOS:`
        oceanContact=oceanDepthSpacing.xz;
        if(oceanParams.x>0.&&oceanParams.w>.5){
          float fade=1.-smoothstep(85.,190.,length(worldPos.xyz-oceanEye.xyz));
          float wet=smoothstep(0.,2.6,oceanContact.x)*
            mix(oceanContact.y,1.,smoothstep(${SHORE_DEPTH_M},${OFFSHORE_WAVE_DEPTH_M}.0,oceanContact.x));
          float scale0=1.-smoothstep(3.,8.,oceanDepthSpacing.y);
          float scale1=1.-smoothstep(1.4,4.,oceanDepthSpacing.y);
          float phase0=dot(worldPos.xyz,oceanWave0.xyz)+oceanWave0.w;
          float phase1=dot(worldPos.xyz,oceanWave1.xyz)+oceanWave1.w;
          worldPos.y+=wet*fade*(oceanSpectrum0.x*scale0*sin(phase0)+oceanSpectrum0.y*scale1*sin(phase1));
        }`,
    };
    if(type!=='fragment')return null;
    return {CUSTOM_FRAGMENT_DEFINITIONS:'uniform sampler2D oceanSkyLut; varying vec2 oceanContact;',
      CUSTOM_FRAGMENT_BEFORE_LIGHTS:`
      if(oceanParams.x>0.){
        vec3 gradient=vec3(0.);
        ${fragment}
        gradient-=dot(gradient,normalW)*normalW;
        float breakerWeight=mix(oceanContact.y,1.,
          smoothstep(${SHORE_DEPTH_M},${OFFSHORE_WAVE_DEPTH_M}.0,oceanContact.x));
        normalW=normalize(normalW-gradient*breakerWeight);
      }`,CUSTOM_FRAGMENT_BEFORE_FOG:`
      if(oceanShore.w>.5&&oceanSky.w>.5){
        vec3 reflection=reflect(-viewDirectionW,normalW);
        float grazing=1.-clamp(dot(viewDirectionW,normalW),0.,1.);
        // F0 ≈ ((1.333-1)/(1.333+1))² for water and air. The sky and
        // broadened stellar glints approximate unresolved wave facets.
        float fresnel=.0204+.9796*pow(grazing,5.);
        vec3 ambientReflection=oceanSky.rgb*(.48+.52*max(0.,reflection.y));
        if(oceanParams.y>.5){
          float elevation=asin(clamp(reflection.y,0.,1.))/1.570796327;
          float azimuth=atan(reflection.x,reflection.z)/6.283185307;
          vec3 sky=max(vec3(0.),texture2D(oceanSkyLut,
            vec2(fract(azimuth),.5+.5*sqrt(elevation))).rgb)/oceanParams.z;
          float reflectedSky=smoothstep(-.05,.07,reflection.y);
          ambientReflection=mix(ambientReflection*.36,toGammaSpace(sky),reflectedSky);
        }
        float shore=1.-exp(-max(0.,oceanContact.x)*.16);
        color.rgb=mix(color.rgb,color.rgb*vec3(.86,1.09,1.08),(1.-shore)*oceanContact.y);
        color.rgb=mix(color.rgb,ambientReflection,fresnel*.84);
        vec3 glints=vec3(0.);
        ${sunDirections.map((direction,i)=>
          `glints+=${sunColors[i]}.rgb*pow(max(0.,dot(reflection,${direction}.xyz)),110.);`
        ).join('\n')}
        color.rgb+=oceanParams.y>.5?toGammaSpace(glints*fresnel):glints*fresnel;
      }
      if(oceanShore.x>0.&&oceanShore.w>.5){
        float depth=max(0.,oceanContact.x);
        float wave0=dot(vPositionW,oceanWave0.xyz)+oceanWave0.w;
        float wave1=dot(vPositionW,oceanWave1.xyz)+oceanWave1.w;
        float stagger=.58*sin(wave0)+.36*sin(wave1*2.);
        float shallow=clamp(depth/oceanShore.x,0.,1.);
        float coastFade=smoothstep(0.,1.,shallow+.39*oceanShore.z*stagger*shallow*(1.-shallow));
        // Moving foam fronts follow the shallow-depth contours and break along the shore.
        float runup=depth*3.6+oceanShore.y+stagger;
        float crest=.5+.5*cos(runup);
        float crestWidth=clamp(fwidth(runup)*.06,.015,.15);
        float foam=smoothstep(.87-crestWidth,.97,crest)*(.62+.38*sin(wave1+wave0))
          *smoothstep(.045,.32,depth)*(1.-smoothstep(.65,oceanShore.x,depth));
        float cameraFade=1.-smoothstep(130.,640.,length(vPositionW-oceanEye.xyz));
        foam*=cameraFade*oceanContact.y*oceanShore.z;
        vec3 foamLight=clamp(color.rgb*1.6+oceanSky.rgb*.40,vec3(0.),vec3(.95));
        color.rgb=mix(color.rgb,foamLight,foam*.8);
        color.a=max(mix(1.,coastFade,oceanContact.y),foam*.52);
      }`};
  }
}
