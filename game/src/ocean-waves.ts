import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase';
import type { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { UniformBuffer } from '@babylonjs/core/Materials/uniformBuffer';
import { dot, type LocalFrame, type Vec3 } from './physics';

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
  liquid=false;
  quality=1.5;
  sky:Vec3=[0,0,0];
  suns:readonly {direction:Vec3;color:Vec3}[]=[];
  private readonly ecef:Vec3[];
  private local:Vec3[];
  private offsets:number[];
  private frequencies:number[];
  constructor(material:StandardMaterial,seed:number,gravity:number){
    super(material,'OceanWaves',210,{},true,true);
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
    const uniforms=['oceanParams','oceanSky',...names,...groups,...sunDirections,...sunColors];
    return {ubo:uniforms.map(name=>({name,size:4,type:'vec4'})),
      fragment:uniforms.map(name=>`uniform vec4 ${name};`).join('\n')};
  }
  bindForSubMesh(buffer:UniformBuffer){
    buffer.updateFloat4('oceanParams',this.liquid?this.bandCount:0,0,0,0);
    buffer.updateFloat4('oceanSky',...this.sky,0);
    for(const [i,name] of sunDirections.entries()){
      buffer.updateFloat4(name,...(this.suns[i]?.direction??[0,0,0]),0);
      buffer.updateFloat4(sunColors[i]!,...(this.suns[i]?.color??[0,0,0]),0);
    }
    for(const [i,name] of [...names,...groups].entries()){
      const phase=(this.offsets[i]!-this.frequencies[i]!*this.timeS)%TAU;
      buffer.updateFloat4(name,...this.local[i]!,phase);
    }
  }
  getCustomCode(type:string){
    if(type!=='fragment')return null;
    return {CUSTOM_FRAGMENT_BEFORE_LIGHTS:`
      if(oceanParams.x>0.){
        vec3 gradient=vec3(0.);
        vec2 oceanGroups=vec2(dot(vPositionW,oceanGroup0.xyz)+oceanGroup0.w,
                              dot(vPositionW,oceanGroup1.xyz)+oceanGroup1.w);
        ${fragment}
        gradient-=dot(gradient,normalW)*normalW;
        normalW=normalize(normalW-gradient);
      }`,CUSTOM_FRAGMENT_BEFORE_FOG:`
      if(oceanParams.x>0.){
        vec3 reflection=reflect(-viewDirectionW,normalW);
        float grazing=1.-clamp(dot(viewDirectionW,normalW),0.,1.);
        // F0 ≈ ((1.333-1)/(1.333+1))² for water and air. The sky and
        // broadened stellar glints approximate unresolved wave facets.
        float fresnel=.0204+.9796*pow(grazing,5.);
        color.rgb=mix(color.rgb,oceanSky.rgb*(.48+.52*max(0.,reflection.y)),fresnel*.84);
        vec3 glints=vec3(0.);
        ${sunDirections.map((direction,i)=>
          `glints+=${sunColors[i]}.rgb*pow(max(0.,dot(reflection,${direction}.xyz)),110.);`
        ).join('\n')}
        color.rgb+=glints*fresnel;
      }`};
  }
}
