import {ShaderMaterial} from '@babylonjs/core/Materials/shaderMaterial';
import {RawTexture} from '@babylonjs/core/Materials/Textures/rawTexture';
import {Texture} from '@babylonjs/core/Materials/Textures/texture';
import {MeshBuilder} from '@babylonjs/core/Meshes/meshBuilder';
import {Vector2,Vector3} from '@babylonjs/core/Maths/math.vector';
import type {Scene} from '@babylonjs/core/scene';
import {Constants} from '@babylonjs/core/Engines/constants';
import type {FreeCamera} from '@babylonjs/core/Cameras/freeCamera';
import {ecefToLocal, localToEcef, type LocalFrame, type Vec3} from '../physics';
import qualityConfig from '../orbit_quality.json';
import {cloudNoiseGLSL} from './noise';

export interface CloudCell {
 quality:string;cell_id:number;ground_m:number;bottom_agl_m?:number;top_agl_m?:number;
 coverage?:number;optical_depth_visual?:number;wind_east_m_s?:number|null;wind_north_m_s?:number|null;
}
export interface AtmosphereDiagnostics {
 model:string;t_s:number;coverage_s:[number,number];environment_sha256:string;terrain_sha256:string;initial_sha256:string;
 run_id:string;cloud_field_sha256:string;grid:[number,number];cells:CloudCell[];
 column:{quality:string};cell_id:number;
 wind:{quality:string;levels:{z_m:number;u_m_s:number|null;v_m_s:number|null}[]};
}
export async function atmosphereDiagnostics(id:string,t:number,lat:number,lon:number,signal:AbortSignal){
 const params=new URLSearchParams({t_s:String(t),latitude_deg:String(lat),longitude_deg:String(lon)});
 const r=await fetch('/api/v1/environment/'+encodeURIComponent(id)+'/atmosphere?'+params,{signal});
 if(!r.ok)throw Error('atmosphere '+r.status);
 return await r.json() as AtmosphereDiagnostics;
}

const shader={
 vertexSource:`attribute vec3 position;
 uniform mat4 worldViewProjection;
 uniform vec3 east,up,north;
 varying vec3 edge;
 void main(){
  edge=east*position.x+up*position.y+north*position.z;
  gl_Position=worldViewProjection*vec4(position,1.);
 }`,
 fragmentSource:`precision highp float;
 uniform mat4 worldViewProjection;
 uniform sampler2D cloudMap,windMap;
 uniform vec3 viewer,east,up,north;
 uniform vec3 light0,light1,light2,lightPower;
 uniform vec3 starColor0,starColor1,starColor2,skyFill;
 uniform float radiusM,outer,phaseTime,pixelAngle;
 uniform vec2 gridSize;
 uniform int raySteps;
 uniform bool linearCloudMap;
 varying vec3 edge;
 ${cloudNoiseGLSL}
 vec2 intersections(vec3 p,vec3 d,float r){
  float b=dot(p,d), discriminant=b*b+r*r-dot(p,p);
  if(discriminant<0.)return vec2(1.,-1.);
  float s=sqrt(discriminant);return vec2(-b-s,-b+s);
 }
 vec4 cell(vec3 direction){
  vec2 uv=vec2(atan(direction.y,direction.x)/6.2831853+.5,direction.z*.5+.5);
  if(linearCloudMap){
   vec4 weighted=texture2D(cloudMap,uv);
   return weighted.z<.001?vec4(0.):vec4(weighted.xy/weighted.z,weighted.zw);
  }
  vec2 ij=uv*gridSize-.5, f=fract(ij);
  vec2 base=(floor(ij)+.5)/gridSize;
  vec2 d=1./gridSize;
  vec4 a=texture2D(cloudMap,base),b=texture2D(cloudMap,base+vec2(d.x,0.));
  vec4 c=texture2D(cloudMap,base+vec2(0.,d.y)),e=texture2D(cloudMap,base+d);
  // Blending thickness weighted by valid coverage prevents a nearby unknown
  // column with an empty texel from pulling cloud altitude to zero.
  vec4 weights=vec4((1.-f.x)*(1.-f.y),f.x*(1.-f.y),(1.-f.x)*f.y,f.x*f.y);
  vec4 cover=vec4(a.z,b.z,c.z,e.z);
  float w=dot(weights,cover);
  if(w<.001)return vec4(0.);
  return vec4(dot(weights,vec4(a.x,b.x,c.x,e.x))/w,
              dot(weights,vec4(a.y,b.y,c.y,e.y))/w,
              w,dot(weights,vec4(a.w,b.w,c.w,e.w)));
 }
 float cloudShadow(vec3 p,vec3 toward,float stride){
  float depth=0.;
  for(int i=0;i<4;i++){
   if(i>=2&&raySteps<=48)break;
   vec3 q=p+toward*stride*(float(i)+.5);
   float altitude=length(q)-1.;
   vec4 c=cell(normalize(q));
   float width=max(1.e-6,c.y-c.x);
   float u=(altitude-c.x)/width;
   if(u>0.&&u<1.&&c.z>.001)depth+=6.*u*(1.-u)*c.w*c.z*stride/width;
  }
  return exp(-min(depth,10.));
 }
 void main(){
  vec3 direction=normalize(edge*outer-viewer);
  bool inside=length(viewer)<outer;
  if((dot(edge,direction)>0.)!=inside)discard;
  // Use camera radius and a unit shell. Distance is converted to metres
  // only after solving the intersection in modest render units.
  vec2 entry=intersections(viewer,direction,outer);
  vec2 ground=intersections(viewer,direction,1.);
  float start=max(0.,entry.x),finish=entry.y;
  if(ground.x>start)finish=min(finish,ground.x);
  if(finish<=start)discard;
  float sampleT=(start+finish)*.5;
  vec4 field=cell(normalize(viewer+direction*sampleT));
  // Above the clouds, sample the cell at the visible cloud side rather
  // than through to the far hemisphere.
  if(!inside)field=cell(normalize(viewer+direction*(start*.9+finish*.1)));
  if(field.z<=.001)discard;
  float bottom=1.+field.x,top=1.+field.y;
  vec2 cap=intersections(viewer,direction,top),base=intersections(viewer,direction,bottom);
  start=max(start,cap.x);finish=min(finish,cap.y);
  if(length(viewer)<bottom&&base.y>0.)start=max(start,base.y);
  else if(base.x>start)finish=min(finish,base.x);
  if(finish<=start)discard;
  float stepSize=(finish-start)/float(raySteps);
  float trans=1.,first=-1.;
  vec3 light=vec3(.0);
  for(int i=0;i<256;i++){
   if(i>=raySteps)break;
   float t=start+(float(i)+.5)*stepSize;
   vec3 p=viewer+direction*t,radial=normalize(p);
   vec4 f=cell(radial);
   float level=(length(p)-1.-f.x)/max(1.e-6,f.y-f.x);
   if(level<0.||level>1.||f.z<.001)continue;
   vec3 localEast=vec3(-radial.y,radial.x,0.);
   localEast/=max(.01,length(localEast));
   vec3 localNorth=cross(radial,localEast);
   vec2 uv=vec2(atan(radial.y,radial.x)/6.2831853+.5,radial.z*.5+.5);
   vec2 wind=texture2D(windMap,uv).xy;
   vec3 advect=(localEast*wind.x+localNorth*wind.y)*phaseTime;
   vec3 q=(p*radiusM-advect)/2900.;
   float detailWeight=1.-smoothstep(1800.,14000.,t*radiusM*pixelAngle);
   float broad=cloudFbm(q*.055+cloudNoise(q*.013)*3.5);
   float fine=cloudFbm(q+cloudNoise(q*.27)*1.1);
   float n=mix(broad,.69*broad+.31*fine,detailWeight);
   float footprint=smoothstep(.64-f.z*.58,.77-f.z*.54,n);
   float bell=6.*level*(1.-level);
   float extinction=f.w*bell*2.1*footprint/max(1.e-6,f.y-f.x);
   float alpha=1.-exp(-min(18.,extinction*stepSize));
   if(alpha>.002&&first<0.)first=t;
   float horizon=-sqrt(max(0.,1.-1./dot(p,p)));
   vec3 sunAngles=vec3(dot(radial,light0),dot(radial,light1),dot(radial,light2));
   vec3 day=smoothstep(vec3(horizon-.012),vec3(horizon+.045),sunAngles)*lightPower;
   if(raySteps>16){
    float stride=(f.y-f.x)/max(.18,max(sunAngles.x,max(sunAngles.y,sunAngles.z)))*.32;
    if(day.x>.003)day.x*=cloudShadow(p,light0,stride);
    if(day.y>.003)day.y*=cloudShadow(p,light1,stride);
    if(day.z>.003)day.z*=cloudShadow(p,light2,stride);
   }
   vec3 sun=starColor0*day.x+starColor1*day.y+starColor2*day.z;
   light+=trans*alpha*(skyFill+sun*.86);
   trans*=1.-alpha;
   if(trans<.013)break;
  }
  if(first<0.||1.-trans<.008)discard;
  vec3 fixedP=(viewer+direction*first)/outer;
  vec3 local=vec3(dot(fixedP,east),dot(fixedP,up),dot(fixedP,north));
  vec4 clip=worldViewProjection*vec4(local,1.);
  gl_FragDepth=clamp(.5*(clip.z/clip.w+1.),0.,1.);
  {
   gl_FragColor=vec4(light/max(.001,1.-trans),1.-trans);
  }
 }`,
};

export class CloudVisual {
 private readonly mesh;
 private readonly material;
 private map:RawTexture|null=null;
 private winds:RawTexture|null=null;
 private response:AtmosphereDiagnostics|null=null;
 private cloudTop=0;
 private raySteps=24;
 constructor(private readonly scene:Scene,private readonly radius:number){
  this.mesh=MeshBuilder.CreateSphere('archived-cloud-volume',{diameter:2,segments:96},scene);
  this.material=new ShaderMaterial('p237-cloud-volume',scene,shader,{
   attributes:['position'],
   uniforms:['worldViewProjection','east','up','north','viewer','light0','light1','light2','lightPower',
    'starColor0','starColor1','starColor2','skyFill',
    'radiusM','outer','phaseTime','pixelAngle','gridSize','raySteps','linearCloudMap'],
   samplers:['cloudMap','windMap'],needAlphaBlending:true,
  });
  this.material.backFaceCulling=false;
  this.material.disableDepthWrite=true;
  this.mesh.material=this.material;this.mesh.isPickable=false;this.mesh.alwaysSelectAsActiveMesh=true;
  this.mesh.setEnabled(false);
  this.material.setFloat('radiusM',radius);
  this.material.setInt('linearCloudMap',Number(scene.getEngine().getCaps().textureFloatLinearFiltering));
 }
 setField(response:AtmosphereDiagnostics|null){
  if(this.response?.cloud_field_sha256===response?.cloud_field_sha256){
   this.response=response;return;
  }
  this.response=response;this.cloudTop=0;
  if(!response){this.mesh.setEnabled(false);return}
  const [h,w]=response.grid;
  const field=new Float32Array(w*h*4),winds=new Float32Array(w*h*4);
  for(const cell of response.cells){
   if(cell.quality!=='PARAMETERIZED'||cell.bottom_agl_m===undefined||cell.top_agl_m===undefined)continue;
   const base=Math.max(10,cell.ground_m+cell.bottom_agl_m),top=Math.max(base+1,cell.ground_m+cell.top_agl_m);
   const coverage=cell.coverage??0,tau=cell.optical_depth_visual??0;
   if(coverage<=0||tau<=0)continue;
   this.cloudTop=Math.max(top,this.cloudTop);
   field.set([coverage*base/this.radius,coverage*top/this.radius,coverage,tau],cell.cell_id*4);
   winds.set([cell.wind_east_m_s??0,cell.wind_north_m_s??0,0,1],cell.cell_id*4);
  }
  this.map?.dispose();
  const sampling=this.scene.getEngine().getCaps().textureFloatLinearFiltering?
   Texture.BILINEAR_SAMPLINGMODE:Texture.NEAREST_SAMPLINGMODE;
  this.map=RawTexture.CreateRGBATexture(field,w,h,this.scene,false,false,sampling,
   Constants.TEXTURETYPE_FLOAT);
  this.map.wrapU=Texture.WRAP_ADDRESSMODE;this.map.wrapV=Texture.CLAMP_ADDRESSMODE;
  this.winds?.dispose();
  this.winds=RawTexture.CreateRGBATexture(winds,w,h,this.scene,false,false,sampling,
   Constants.TEXTURETYPE_FLOAT);
  this.winds.wrapU=Texture.WRAP_ADDRESSMODE;this.winds.wrapV=Texture.CLAMP_ADDRESSMODE;
  this.material.setTexture('windMap',this.winds);
  this.material.setTexture('cloudMap',this.map);this.material.setVector2('gridSize',new Vector2(w,h));
 }
 update(camera:FreeCamera,frame:LocalFrame|null,time:number,quality:number,system:boolean,
   directions:readonly Vec3[],flux:readonly number[],colors:readonly Vec3[],sky:Vec3){
  const show=!system&&this.cloudTop>0&&!!this.response;
  this.mesh.setEnabled(show);
  if(!show||!this.response)return;
  const vec=([x,y,z]:Vec3)=>new Vector3(x,y,z);
  const position=camera.position;
  const fixed=frame?localToEcef(frame,position.x,position.y,position.z):
   [position.x*this.radius/160,position.z*this.radius/160,position.y*this.radius/160] as Vec3;
  const outer=1+(this.cloudTop+70)/this.radius;
  this.mesh.position.copyFrom(frame?vec(ecefToLocal(frame,[0,0,0])):Vector3.Zero());
  this.mesh.scaling.setAll((frame?this.radius:160)*outer);
  this.mesh.layerMask=frame?0x0fffffff:0x10000000;
  this.material.setVector3('viewer',vec(fixed).scaleInPlace(1/this.radius));
  this.material.setFloat('outer',outer);
  this.material.setVector3('east',vec(frame?.east??[1,0,0]));
  this.material.setVector3('up',vec(frame?.up??[0,0,1]));
  this.material.setVector3('north',vec(frame?.north??[0,1,0]));
  const tier=quality<1?'Ultra':quality===1?'High':quality<2?'Medium':'Low';
  this.raySteps=tier==='Ultra'?256:tier==='High'?128:Math.max(16,qualityConfig.tiers[tier].ray_steps);
  this.material.setInt('raySteps',this.raySteps);
  this.material.setFloat('phaseTime',Math.max(0,time-this.response.coverage_s[0]));
  this.material.setFloat('pixelAngle',2*Math.tan(camera.fov/2)/this.scene.getEngine().getRenderHeight());
  const total=Math.max(1,flux.reduce((sum,p)=>sum+p,0));
  this.material.setVector3('lightPower',vec([0,1,2].map(i=>(flux[i]??0)/total) as Vec3));
  this.material.setVector3('skyFill',vec(sky).scaleInPlace(.28));
  for(let i=0;i<3;i++){
   this.material.setVector3('light'+i,vec(directions[i]??[0,0,0]));
   this.material.setVector3('starColor'+i,vec(colors[i]??[0,0,0]));
  }
 }
 get stats(){
  const local=this.response?.cells[this.response.cell_id];
  return {enabled:this.mesh.isEnabled(),topM:this.cloudTop,raySteps:this.raySteps,
   textureSize:this.map?[this.map.getSize().width,this.map.getSize().height]:null,
   localBottomM:local?.bottom_agl_m??null,localTopM:local?.top_agl_m??null,
   field:this.response?.cloud_field_sha256??null,quality:this.response?.column.quality??'UNAVAILABLE',
   wind:this.response?.wind.quality??'UNAVAILABLE',local:this.response?.cells[this.response.cell_id]?.quality??null};
 }
 dispose(){this.winds?.dispose();this.map?.dispose();this.mesh.dispose(false,true)}
}
