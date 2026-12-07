import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase';
import type { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { UniformBuffer } from '@babylonjs/core/Materials/uniformBuffer';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import type { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { SKY_WHITE } from './spectral-sky-view';
import { dot, type LocalFrame, type Vec3 } from './physics';
import {OFFSHORE_WAVE_DEPTH_M,SHORE_DEPTH_M} from './coast-contact';

const TAU=2*Math.PI;
const bands=[
  {wavelength:18,slope:.12},{wavelength:8.5,slope:.095},{wavelength:3.6,slope:.075},
  {wavelength:1.4,slope:.054},{wavelength:.44,slope:.038},
  {wavelength:.15,slope:.028},{wavelength:.055,slope:.018},
];
const names=bands.map((_,i)=>`oceanWave${i}`);
const groups=['oceanGroup0','oceanGroup1'];
const sunDirections=['oceanSun0','oceanSun1','oceanSun2'];
const sunColors=['oceanTint0','oceanTint1','oceanTint2'];
const fragment=bands.map(({slope},i)=>`
  if(oceanParams.x>${i}.5){
    float phase=dot(vPositionW,${names[i]}.xyz)+${names[i]}.w;
    float footprint=length(vec2(dot(dFdx(vPositionW),${names[i]}.xyz),
                                dot(dFdy(vPositionW),${names[i]}.xyz)));
    float modulation=.9*sin(oceanGroups.x+${i}.2)+.7*sin(oceanGroups.y-${i}.7);
    float packet=.66+.34*cos(oceanGroups.y+oceanGroups.x+${i}.2);
    gradient+=normalize(${names[i]}.xyz)*cos(phase+modulation)*${slope}*packet*
      (1.-smoothstep(.45,2.8,footprint));
  }`).join('\n');

/** Display waves in a fixed planetary frame so tile boundaries and rebases agree. */
export class OceanWaves extends MaterialPluginBase {
  timeS=0;
  geometry=true;
  reflection=true;
  liquid=false;
  quality=1.5;
  sky:Vec3=[0,0,0];
  skyLut:Texture|null=null;
  suns:readonly {direction:Vec3;color:Vec3}[]=[];
  private readonly ecef:Vec3[];
  private local:Vec3[];
  private offsets:number[];
  private frequencies:number[];
  private readonly blank:RawTexture;
  constructor(material:StandardMaterial,seed:number,gravity:number,private readonly shoreDepth=0){
    super(material,'OceanWaves',210,{},true,true);
    this.blank=RawTexture.CreateRGBATexture(new Uint8Array(4),1,1,material.getScene(),false);
    const turn=(seed>>>0)%1021*.00982;
    this.ecef=[...bands.map(band=>band.wavelength),48,31].map((wavelength,i)=>{
      const angle=turn+i*2.399963, tilt=Math.sin(i*1.38+turn)*.68;
      const scale=TAU/wavelength;
      return [Math.cos(angle)*Math.cos(tilt)*scale,Math.sin(angle)*Math.cos(tilt)*scale,
        Math.sin(tilt)*scale];
    });
    this.local=this.ecef;
    this.offsets=this.ecef.map((_,i)=>turn+i*1.78);
    this.frequencies=[...bands.map(band=>band.wavelength),48,31].map(wavelength=>{
      const k=TAU/wavelength;
      // Deep-water gravity/capillary dispersion for the existing water surface.
      // The representative 293 K pure-water coefficients govern visual motion only.
      return Math.sqrt(gravity*k+.07274/998.21*k*k*k);
    });
  }
  get bandCount(){return this.quality>=2?2:this.quality>1?3:this.quality>=1?5:7}
  frame(frame:LocalFrame){
    this.local=this.ecef.map(k=>[dot(k,frame.east),dot(k,frame.up),dot(k,frame.north)]);
    this.offsets=this.ecef.map((k,i)=>(dot(k,frame.originEcef)+i*1.78)%TAU);
  }
  getUniforms(){
    const uniforms=['oceanParams','oceanSky','oceanEye','oceanShore',...names,...groups,...sunDirections,...sunColors];
    return {ubo:uniforms.map(name=>({name,size:4,type:'vec4'})),
      vertex:['oceanParams','oceanEye',...names.slice(0,2),...groups].map(name=>
        `uniform vec4 ${name};`).join('\n'),
      fragment:uniforms.map(name=>`uniform vec4 ${name};`).join('\n')};
  }
  getAttributes(attributes:string[]){attributes.push('oceanDepthSpacing')}
  getSamplers(samplers:string[]){samplers.push('oceanSkyLut')}
  bindForSubMesh(buffer:UniformBuffer){
    const eye=this._material.getScene().activeCamera?.globalPosition;
    buffer.updateFloat4('oceanParams',this.liquid?this.bandCount:0,this.skyLut?1:0,SKY_WHITE,Number(this.geometry));
    buffer.updateFloat4('oceanEye',eye?.x??0,eye?.y??0,eye?.z??0,0);
    buffer.updateFloat4('oceanShore',this.shoreDepth,(this.timeS*2.3)%TAU,0,0);
    buffer.setTexture('oceanSkyLut',this.skyLut??this.blank);
    buffer.updateFloat4('oceanSky',...this.sky,Number(this.reflection));
    for(const [i,name] of sunDirections.entries()){
      buffer.updateFloat4(name,...(this.suns[i]?.direction??[0,0,0]),0);
      buffer.updateFloat4(sunColors[i]!,...(this.suns[i]?.color??[0,0,0]),0);
    }
    for(const [i,name] of [...names,...groups].entries()){
      const phase=(this.offsets[i]!-this.frequencies[i]!*this.timeS)%TAU;
      buffer.updateFloat4(name,...this.local[i]!,phase);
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
          float envelope=.73+.27*cos(dot(worldPos.xyz,oceanGroup0.xyz)+oceanGroup0.w
                                     +dot(worldPos.xyz,oceanGroup1.xyz)+oceanGroup1.w);
          float phase0=dot(worldPos.xyz,oceanWave0.xyz)+oceanWave0.w;
          float phase1=dot(worldPos.xyz,oceanWave1.xyz)+oceanWave1.w;
          worldPos.y+=wet*fade*envelope*(.34*scale0*sin(phase0)+.12*scale1*sin(phase1));
        }`,
    };
    if(type!=='fragment')return null;
    return {CUSTOM_FRAGMENT_DEFINITIONS:'uniform sampler2D oceanSkyLut; varying vec2 oceanContact;',
      CUSTOM_FRAGMENT_BEFORE_LIGHTS:`
      if(oceanParams.x>0.){
        vec3 gradient=vec3(0.);
        vec2 oceanGroups=vec2(dot(vPositionW,oceanGroup0.xyz)+oceanGroup0.w,
                              dot(vPositionW,oceanGroup1.xyz)+oceanGroup1.w);
        ${fragment}
        gradient-=dot(gradient,normalW)*normalW;
        float breakerWeight=mix(oceanContact.y,1.,
          smoothstep(${SHORE_DEPTH_M},${OFFSHORE_WAVE_DEPTH_M}.0,oceanContact.x));
        normalW=normalize(normalW-gradient*breakerWeight);
      }`,CUSTOM_FRAGMENT_BEFORE_FOG:`
      if(oceanParams.x>0.&&oceanSky.w>.5){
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
      if(oceanShore.x>0.&&oceanParams.x>0.){
        float depth=max(0.,oceanContact.x);
        float wave0=dot(vPositionW,oceanGroup0.xyz)+oceanGroup0.w;
        float wave1=dot(vPositionW,oceanGroup1.xyz)+oceanGroup1.w;
        float stagger=.58*sin(wave0)+.36*sin(wave1*2.);
        float shallow=clamp(depth/oceanShore.x,0.,1.);
        float coastFade=smoothstep(0.,1.,shallow+.39*stagger*shallow*(1.-shallow));
        // Moving foam fronts follow the shallow-depth contours and break along the shore.
        float runup=depth*3.6+oceanShore.y+stagger;
        float crest=.5+.5*cos(runup);
        float crestWidth=clamp(fwidth(runup)*.06,.015,.15);
        float foam=smoothstep(.87-crestWidth,.97,crest)*(.62+.38*sin(wave1+wave0))
          *smoothstep(.045,.32,depth)*(1.-smoothstep(.65,oceanShore.x,depth));
        float cameraFade=1.-smoothstep(130.,640.,length(vPositionW-oceanEye.xyz));
        foam*=cameraFade*oceanContact.y;
        vec3 foamLight=clamp(color.rgb*1.6+oceanSky.rgb*.40,vec3(0.),vec3(.95));
        color.rgb=mix(color.rgb,foamLight,foam*.8);
        color.a=max(mix(1.,coastFade,oceanContact.y),foam*.52);
      }`};
  }
}
