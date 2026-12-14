import {ShaderMaterial} from '@babylonjs/core/Materials/shaderMaterial';
import {RawTexture} from '@babylonjs/core/Materials/Textures/rawTexture';
import {RawTexture3D} from '@babylonjs/core/Materials/Textures/rawTexture3D';
import {Texture} from '@babylonjs/core/Materials/Textures/texture';
import {MeshBuilder} from '@babylonjs/core/Meshes/meshBuilder';
import {Vector2,Vector3,Vector4} from '@babylonjs/core/Maths/math.vector';
import type {Engine} from '@babylonjs/core/Engines/engine';
import type {WebGPUEngine} from '@babylonjs/core/Engines/webgpuEngine';
import type {Scene} from '@babylonjs/core/scene';
import '@babylonjs/core/Rendering/depthRendererSceneComponent';
import type {DepthRenderer} from '@babylonjs/core/Rendering/depthRenderer';
import {Constants} from '@babylonjs/core/Engines/constants';
import type {FreeCamera} from '@babylonjs/core/Cameras/freeCamera';
import {localToEcef, type LocalFrame, type Vec3} from '../physics';
import qualityConfig from '../orbit_quality.json';
import {cloudNoiseGLSL} from './noise';
import type {CloudVolumeTarget} from './volume-target';
import {CLOUD_WEATHER_VERSION} from './weather-atlas';
import {scienceJson} from '../performance-requests';
import type {CloudShadowSource} from './ground-shadow';

export interface CloudCell {
 quality:string;cell_id:number;ground_m:number;bottom_agl_m?:number;top_agl_m?:number;
 species_candidate?:string;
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
 return scienceJson<AtmosphereDiagnostics>('/api/v1/environment/'+encodeURIComponent(id)+'/atmosphere?'+params,{signal});
}

const shader={
 vertexSource:`attribute vec3 position;
 varying vec2 screen;
 void main(){
  screen=position.xy*2.;
  gl_Position=vec4(screen,0.,1.);
 }`,
 fragmentSource:`
 #ifdef CLOUD_TARGET
 #extension GL_EXT_draw_buffers : require
 #endif
 precision highp float;
 #ifdef CLOUD_TARGET
 layout(location = 0) out vec4 glFragData[2];
 #endif
 uniform vec4 clipDepth;
 uniform highp sampler2D cloudMap,windMap,weatherMap,phaseMap,surfaceDepth;
 uniform highp sampler3D erosionMap;
 uniform vec3 viewer,rayRight,rayUp,rayForward;
 uniform vec3 light0,light1,light2,lightPower;
 uniform vec3 starColor0,starColor1,starColor2,skyFill;
 uniform float radiusM,sceneRadius,inner,outer,solidRadius,phaseTime,pixelAngle,atlasReady;
 uniform vec2 gridSize;
 uniform int raySteps,stepBudget,debugView;
 uniform bool linearCloudMap,selfShadow,hasSurfaceDepth,topDownDepth;
 varying vec2 screen;
 ${cloudNoiseGLSL}
 vec2 intersections(vec3 p,vec3 d,float r){
  float b=dot(p,d), distance=length(p);
  float discriminant=b*b+(r-distance)*(r+distance);
  if(discriminant<0.)return vec2(1.,-1.);
  float s=sqrt(discriminant);return vec2(-b-s,-b+s);
 }
 vec4 cell(vec3 direction){
  vec2 uv=vec2(atan(direction.y,direction.x)/6.2831853+.5,direction.z*.5+.5);
  if(linearCloudMap){
   vec4 weighted=textureLod(cloudMap,uv,0.);
   return weighted.z<.001?vec4(0.):vec4(weighted.xy/weighted.z,weighted.zw);
  }
  vec2 ij=uv*gridSize-.5, f=fract(ij);
  vec2 base=(floor(ij)+.5)/gridSize;
  vec2 d=1./gridSize;
  vec4 a=textureLod(cloudMap,base,0.),b=textureLod(cloudMap,base+vec2(d.x,0.),0.);
  vec4 c=textureLod(cloudMap,base+vec2(0.,d.y),0.),e=textureLod(cloudMap,base+d,0.);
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
 vec2 cloudUV(vec3 localRadial){
  return vec2(atan(localRadial.y,localRadial.x)/6.2831853+.5,localRadial.z*.5+.5);
 }
 void main(){
  // Construct the ray from the projection instead of the triangles of a
  // planetary proxy. Both near-surface and orbit views use the same ray.
  vec3 direction=normalize(rayForward+screen.x*rayRight+screen.y*rayUp);
  vec2 entry=intersections(viewer,direction,outer);
  float start=max(0.,entry.x),finish=entry.y;
  float viewScale=sceneRadius*dot(direction,rayForward);
  float surfaceStop=finish,surfaceZ=0.;
  if(hasSurfaceDepth){
   vec2 depthUV=screen*.5+.5;
   if(topDownDepth)depthUV.y=1.-depthUV.y;
   surfaceZ=textureLod(surfaceDepth,depthUV,0.).r;
   if(surfaceZ>0.)surfaceStop=surfaceZ/viewScale;
  }
  else{
   vec2 ground=intersections(viewer,direction,solidRadius);
   if(ground.y>=ground.x&&ground.x>start)finish=min(finish,ground.x);
  }
  if(finish<=start)discard;
  // Use the envelope of the archived layers. A midpoint column alone
  // cannot determine whether another column along a grazing ray is cloudy.
  vec2 base=intersections(viewer,direction,inner);
  if(base.y>=base.x){
   if(length(viewer)<inner&&base.y>0.)start=max(start,base.y);
   else if(base.x>start)finish=min(finish,base.x);
  }
  if(finish<=start)discard;
  float span=finish-start;
  finish=min(finish,surfaceStop);
  if(finish<=start)discard;
  // Refine long, grazing local rays independently of the main display
  // resolution. A shorter final segment avoids redistributing every sample.
  float stepSize=max(span/float(stepBudget),min(span/float(raySteps),3000./radiusM));
  float stepMetres=stepSize*radiusM;
  float filterWidth=.06*smoothstep(1000.,8000.,stepMetres);
  float middleDetail=1.-.35*smoothstep(6000.,22000.,stepMetres);
  float erosionDetail=1.-.65*smoothstep(1200.,6000.,stepMetres);
  float trans=1.,first=-1.;
  vec3 debugColor=vec3(0.);
  // The sampling offset follows the ray in the planet frame, so a camera
  // pan cannot slide the cloud volume past a screen-locked checker pattern.
  float jitter=cloudNoise(direction*220.);
  float jitterRange=mix(.45,.16,smoothstep(25000.,100000.,(finish-start)*radiusM));
  vec3 light=vec3(.0);
  for(int i=0;i<256;i++){
   if(i>=stepBudget)break;
   float segmentStart=start+float(i)*stepSize;
   float segmentLength=min(stepSize,finish-segmentStart);
   if(segmentLength<=0.)break;
   float t=segmentStart+(.5+(jitter-.5)*jitterRange)*segmentLength;
   vec3 p=viewer+direction*t,radial=normalize(p);
   vec4 f=cell(radial);
   float level=(length(p)-1.-f.x)/max(1.e-6,f.y-f.x);
   if(level<0.||level>1.||f.z<.001)continue;
   vec3 localEast=vec3(-radial.y,radial.x,0.);
   localEast/=max(.01,length(localEast));
   vec3 localNorth=cross(radial,localEast);
   vec2 uv=cloudUV(radial);
   vec2 index=(floor(uv*gridSize)+.5)/gridSize;
   vec2 phase=textureLod(phaseMap,index,0.).rg;
   if(phase.x<.5)continue;
   vec2 wind=textureLod(windMap,uv,0.).xy;
   vec3 advect=(localEast*wind.x+localNorth*wind.y)*phaseTime;
   vec3 q=(p*radiusM-advect)/2900.;
   float detailWeight=erosionDetail*(1.-smoothstep(1800.,14000.,t*radiusM*pixelAngle));
   float projected=max(1.,t*pixelAngle*float(textureSize(weatherMap,0).x)/6.2831853);
   float regional=atlasReady>.5?textureLod(weatherMap,uv,log2(projected)).r*(255./128.):1.;
   if(regional<.04)continue;
   float ice=phase.y;
   vec3 finePosition=q*vec3(1.,1.,mix(1.,2.7,ice));
   float low=cloudNoise(q*.082+cloudNoise(q*.025)*2.6);
   float middle=mix(.5,cloudNoise(q*.25+low*.85),middleDetail);
   float broad=.73*low+.27*middle;
   float fine=detailWeight>.005?textureLod(erosionMap,fract(finePosition*.39),
     log2(max(1.,t*radiusM*pixelAngle/30.))).r:.35;
   float n=broad+.32*(fine-.35)*detailWeight;
   float threshold=.65-f.z*.48-.18*(regional-1.);
   float footprint=smoothstep(threshold-filterWidth,threshold+.15+filterWidth,n);
   float vertical=sin(3.14159265*level);
   float bell=mix(6.*level*(1.-level),vertical*vertical*1.98,ice);
   float extinction=f.w*bell*regional*2.1*footprint/max(1.e-6,f.y-f.x);
   if(extinction<=0.)continue;
   float alpha=1.-exp(-min(18.,extinction*segmentLength));
   if(alpha<=0.)continue;
   if(first<0.&&1.-trans*(1.-alpha)>.002)first=t;
   float horizon=-sqrt(max(0.,1.-1./dot(p,p)));
   vec3 sunAngles=vec3(dot(radial,light0),dot(radial,light1),dot(radial,light2));
   vec3 day=smoothstep(vec3(horizon-.012),vec3(horizon+.045),sunAngles)*lightPower;
   if(selfShadow&&raySteps>16){
    float stride=(f.y-f.x)/max(.18,max(sunAngles.x,max(sunAngles.y,sunAngles.z)))*.32;
    if(day.x>.003)day.x*=cloudShadow(p,light0,stride);
    if(day.y>.003)day.y*=cloudShadow(p,light1,stride);
    if(day.z>.003)day.z*=cloudShadow(p,light2,stride);
   }
   vec3 sun=starColor0*day.x+starColor1*day.y+starColor2*day.z;
   if(debugView==1)debugColor+=trans*alpha*vec3(f.z,regional*.5,phase.x*.2);
   if(debugView==2)debugColor+=trans*alpha*vec3(footprint*bell*.42);
   if(debugView==3)debugColor+=trans*alpha*vec3(level,1.-level,ice);
   if(debugView==4)debugColor+=trans*alpha*vec3(1.-exp(-f.w*.22),ice,.14);
   light+=trans*alpha*(skyFill+sun*.86);
   trans*=1.-alpha;
   if(trans<.013)break;
  }
  if(first<0.||1.-trans<.008)discard;
  // Project the ray distance directly in view space. Subtracting the
  // planet centre here would lose precision against the scene depth buffer.
  float z=first*viewScale;
  float w=clipDepth.y*z+clipDepth.w;
  if(w<=0.)discard;
  float depth=(clipDepth.x*z+clipDepth.z)/w;
  if(depth>1.)discard;
  #ifdef CLOUD_TARGET
   gl_FragData[0]=vec4(debugView==0?light:debugColor,1.-trans);
   gl_FragData[1]=vec4(z,surfaceZ,0.,1.);
  #else
  #ifdef HALF_Z_RANGE
   gl_FragDepth=clamp(depth,0.,1.);
  #else
   gl_FragDepth=clamp(.5*(depth+1.),0.,1.);
  #endif
  {
   gl_FragColor=vec4((debugView==0?light:debugColor)/max(.001,1.-trans),1.-trans);
  }
  #endif
 }`,
};

export class CloudVisual {
 private readonly mesh;
 private readonly material;
 private map:RawTexture|null=null;
 private winds:RawTexture|null=null;
 private phase:RawTexture|null=null;
 private weather:RawTexture;
 private detail:RawTexture3D;
 private detailEdge=1;
 private detailTask=0;
 private computeMode='CPU_WORKER';
 private computeMs:number|null=null;
 private disposed=false;
 private worker:Worker|null=null;
 private fieldMask:string|null=null;
 private atlasKey='';
 private workerId=0;
 private requestedAt=0;
 private atlasMs:number|null=null;
 private atlasUploadCpuMs:number|null=null;
 private atlasMipmapCpuMs:number|null=null;
 private upload:{id:number;data:Uint8Array;width:number;height:number;row:number;
  texture:RawTexture|null;cpuMs:number}|null=null;
 private static readonly uploadBudget=512*1024;
 private lastAtlasUploadBytes:number|null=null;
 private noiseMs:number|null=null;
 private ready=false;
 private atlasFailure:string|null=null;
 private atlasLimit:string|null=null;
 shadow:CloudShadowSource|null=null;
 private response:AtmosphereDiagnostics|null=null;
 private cloudTop=-Infinity;
 private cloudBottom=Infinity;
 private lowestGround=0;
 private visible=true;
 private raySteps=24;
 private grazingSteps=48;
 private surfaceDepth:DepthRenderer|null=null;
 private depthCamera:FreeCamera|null=null;
 private volumeTarget:CloudVolumeTarget|null=null;
 private detached=false;
 constructor(private readonly scene:Scene,private readonly radius:number,private readonly seed:number,private readonly compute=true,private readonly targetClass?:typeof CloudVolumeTarget,private readonly temporal=false){
  this.mesh=MeshBuilder.CreatePlane('archived-cloud-volume',{size:1},scene);
  this.material=new ShaderMaterial('p237-cloud-volume',scene,shader,{
   attributes:['position'],
   defines:scene.getEngine().isNDCHalfZRange?['HALF_Z_RANGE']:[],
   uniforms:['clipDepth','rayRight','rayUp','rayForward','viewer','light0','light1','light2','lightPower',
    'starColor0','starColor1','starColor2','skyFill',
    'radiusM','sceneRadius','inner','outer','solidRadius','phaseTime','pixelAngle','gridSize','raySteps','stepBudget','linearCloudMap','atlasReady','debugView','selfShadow','hasSurfaceDepth','topDownDepth'],
   samplers:['cloudMap','windMap','phaseMap','erosionMap','weatherMap','surfaceDepth'],needAlphaBlending:true,
  });
  this.material.backFaceCulling=false;
  this.material.disableDepthWrite=true;
  this.mesh.material=this.material;this.mesh.isPickable=false;this.mesh.alwaysSelectAsActiveMesh=true;
  this.mesh.setEnabled(false);
  this.material.setFloat('radiusM',radius);
  this.material.setInt('linearCloudMap',Number(scene.getEngine().getCaps().textureFloatLinearFiltering));
  this.weather=RawTexture.CreateRTexture(new Uint8Array([128]),1,1,scene,false,false,
   Texture.BILINEAR_SAMPLINGMODE,Constants.TEXTURETYPE_UNSIGNED_BYTE);
  this.detail=new RawTexture3D(new Uint8Array([90]),1,1,1,Constants.TEXTUREFORMAT_RED,scene,false,
   false,Texture.BILINEAR_SAMPLINGMODE,Constants.TEXTURETYPE_UNSIGNED_BYTE);
  this.material.setTexture('weatherMap',this.weather);
  this.material.setTexture('surfaceDepth',this.weather);
  this.material.setTexture('erosionMap',this.detail);
  this.material.setInt('topDownDepth',Number(scene.getEngine().isWebGPU));
  this.material.setFloat('atlasReady',0);
  this.material.setInt('debugView',0);
  this.material.setInt('selfShadow',1);
 }
 setField(response:AtmosphereDiagnostics|null){
  if(this.response?.cloud_field_sha256===response?.cloud_field_sha256){
   this.response=response;return;
  }
  this.response=response;this.cloudTop=-Infinity;this.cloudBottom=Infinity;this.lowestGround=0;
  if(!response){this.mesh.setEnabled(false);return}
  const [h,w]=response.grid;
  const field=new Float32Array(w*h*4),winds=new Float32Array(w*h*4);
  const phases=new Uint8Array(w*h*4);
  for(const cell of response.cells){
   this.lowestGround=Math.min(this.lowestGround,cell.ground_m);
   if(cell.quality!=='PARAMETERIZED'||cell.bottom_agl_m===undefined||cell.top_agl_m===undefined)continue;
   // Terrain and clouds both use signed altitude from the reference radius.
   const base=cell.ground_m+cell.bottom_agl_m;
   const top=Math.max(base+1,cell.ground_m+cell.top_agl_m);
   const coverage=cell.coverage??0,tau=cell.optical_depth_visual??0;
   if(coverage<=0||tau<=0)continue;
   this.cloudTop=Math.max(top,this.cloudTop);
   this.cloudBottom=Math.min(base,this.cloudBottom);
   field.set([coverage*base/this.radius,coverage*top/this.radius,coverage,tau],cell.cell_id*4);
   winds.set([cell.wind_east_m_s??0,cell.wind_north_m_s??0,0,1],cell.cell_id*4);
   phases.set([255,cell.species_candidate==='C02'?255:0,0,255],cell.cell_id*4);
  }
  const sampling=this.scene.getEngine().getCaps().textureFloatLinearFiltering?
   Texture.BILINEAR_SAMPLINGMODE:Texture.NEAREST_SAMPLINGMODE;
  if(this.map?.getSize().width===w&&this.map.getSize().height===h&&this.winds&&this.phase){
   this.map.update(field);this.winds.update(winds);this.phase.update(phases);
  }else{
   this.map?.dispose();this.winds?.dispose();this.phase?.dispose();
   this.map=RawTexture.CreateRGBATexture(field,w,h,this.scene,false,false,sampling,
    Constants.TEXTURETYPE_FLOAT);
   this.map.wrapU=Texture.WRAP_ADDRESSMODE;this.map.wrapV=Texture.CLAMP_ADDRESSMODE;
   this.winds=RawTexture.CreateRGBATexture(winds,w,h,this.scene,false,false,sampling,
    Constants.TEXTURETYPE_FLOAT);
   this.winds.wrapU=Texture.WRAP_ADDRESSMODE;this.winds.wrapV=Texture.CLAMP_ADDRESSMODE;
   this.material.setTexture('windMap',this.winds);
   this.phase=RawTexture.CreateRGBATexture(phases,w,h,this.scene,false,false,Texture.NEAREST_SAMPLINGMODE);
   this.phase.wrapU=Texture.WRAP_ADDRESSMODE;this.phase.wrapV=Texture.CLAMP_ADDRESSMODE;
   this.material.setTexture('phaseMap',this.phase);
  }
  this.material.setTexture('cloudMap',this.map);this.material.setVector2('gridSize',new Vector2(w,h));
  this.fieldMask=Array.from({length:w*h},(_,i)=>phases[i*4]?'1':'0').join('');
 }
 private setDetail(data:Uint8Array,edge:number){
  this.detail.dispose();
  this.detail=new RawTexture3D(data,edge,edge,edge,Constants.TEXTUREFORMAT_RED,this.scene,true,
   false,Texture.TRILINEAR_SAMPLINGMODE,Constants.TEXTURETYPE_UNSIGNED_BYTE);
  this.detail.wrapU=this.detail.wrapV=this.detail.wrapR=Texture.WRAP_ADDRESSMODE;
  this.detailEdge=edge;this.material.setTexture('erosionMap',this.detail);
  this.noiseMs=performance.now()-this.requestedAt;
 }
 private async gpuDetail(id:number,edge:number){
  const task=++this.detailTask,start=performance.now();
  try{
   const {buildCloudDetailGPU}=await import('./cloud-detail-compute');
   if(this.disposed||id!==this.workerId)return;
   const result=await buildCloudDetailGPU(this.scene.getEngine() as WebGPUEngine,edge,this.seed);
   if(this.disposed||task!==this.detailTask||id!==this.workerId)return;
   this.setDetail(result,edge);
   this.computeMs=performance.now()-start;
   this.computeMode='WEBGPU_COMPUTE';
  }catch{
   if(!this.disposed&&task===this.detailTask&&id===this.workerId){
    this.computeMode='CPU_WORKER_FALLBACK';
    this.worker?.postMessage({id,edge,seed:this.seed,detailOnly:true});
   }
  }
 }
 private uploadWeather(){
  const upload=this.upload;
  if(!upload)return;
  if(upload.id!==this.workerId){upload.texture?.dispose();this.upload=null;return}
  const engine=this.scene.getEngine() as Engine|WebGPUEngine;
  const start=performance.now();
  try{
   if(!upload.texture){
    upload.texture=RawTexture.CreateRTexture(null,upload.width,upload.height,this.scene,true,false,
     Texture.TRILINEAR_SAMPLINGMODE,Constants.TEXTURETYPE_UNSIGNED_BYTE);
   }
   const internal=upload.texture.getInternalTexture()!;
   const rows=Math.min(upload.height-upload.row,
    Math.max(1,Math.floor(CloudVisual.uploadBudget/upload.width)));
   const end=upload.row+rows;
   const batch=upload.data.subarray(upload.row*upload.width,end*upload.width);
   engine.updateTextureData(internal,batch,0,upload.row,upload.width,rows);
   upload.cpuMs+=performance.now()-start;
   this.lastAtlasUploadBytes=batch.byteLength;
   upload.row=end;
   if(end<upload.height)return;
   const mipStart=performance.now();
   engine.generateMipmaps(internal);
   this.atlasMipmapCpuMs=performance.now()-mipStart;
   // Retain the CPU image for Babylon's WebGL context restoration.
   if(!engine.isWebGPU)internal._bufferView=upload.data;
   this.weather.dispose();this.weather=upload.texture;
   this.weather.wrapU=Texture.WRAP_ADDRESSMODE;this.weather.wrapV=Texture.CLAMP_ADDRESSMODE;
   this.material.setTexture('weatherMap',this.weather);
   if(!this.surfaceDepth)this.material.setTexture('surfaceDepth',this.weather);
   this.atlasMs=performance.now()-this.requestedAt;
   this.atlasUploadCpuMs=upload.cpuMs;
   this.ready=true;this.material.setFloat('atlasReady',1);
   this.upload=null;
  }catch{
   upload.texture?.dispose();this.upload=null;
   this.atlasFailure='WEATHER_TEXTURE_UPLOAD_FAILED';
  }
 }
 private weatherAtlas(tier:keyof typeof qualityConfig.tiers){
  if(!this.response||!this.fieldMask||this.atlasFailure)return;
  const caps=this.scene.getEngine().getCaps();
  const requestedWidth=({Low:1024,Medium:2048,High:4096,Ultra:8192})[tier];
  const targetWidth=Math.min(caps.maxTextureSize,requestedWidth);
  this.atlasLimit=targetWidth<requestedWidth?'GPU_MAX_TEXTURE_SIZE_'+targetWidth:null;
  const edge=({Low:32,Medium:64,High:128,Ultra:128})[tier];
  const key=[tier,this.response.grid.join('x'),this.fieldMask].join('/');
  if(this.atlasKey===key)return;
  this.atlasKey=key;this.ready=false;
  this.material.setFloat('atlasReady',0);
  try{
   if(!this.worker){
    this.worker=new Worker(new URL('./weather-atlas.worker.ts',import.meta.url),{type:'module'});
    this.worker.onerror=()=>{this.atlasFailure='WEATHER_WORKER_FAILED'};
    this.worker.onmessage=({data})=>{
     if(data.id!==this.workerId)return;
     if(data.atlas){
      const {texture,width,height}=data.atlas;
      this.upload?.texture?.dispose();
      this.upload={id:data.id,data:texture,width,height,row:0,texture:null,cpuMs:0};
     }
     if(data.detail)this.setDetail(data.detail,data.edge);
    };
   }
   this.requestedAt=performance.now();
   const id=++this.workerId;
   const requestedDetail=this.detailEdge===edge?0:edge;
   const engine=this.scene.getEngine();
   const gpu=!!requestedDetail&&this.compute&&engine.isWebGPU&&engine.getCaps().supportComputeShaders;
   this.worker.postMessage({id,grid:this.response.grid,targetWidth,
    edge:gpu?0:requestedDetail,seed:this.seed,active:Array.from(this.fieldMask,x=>x==='1')});
   if(gpu)void this.gpuDetail(id,requestedDetail);
  }catch{this.atlasFailure='WEATHER_TEXTURE_UNAVAILABLE'}
 }
 private updateSurfaceDepth(camera:FreeCamera,enabled:boolean){
  const engine=this.scene.getEngine();
  if(!enabled||!engine.getCaps().textureFloatRender){
   if(this.surfaceDepth)this.surfaceDepth.enabled=false;
   this.material.setInt('hasSurfaceDepth',0);
   return;
  }
  if(!this.surfaceDepth||this.depthCamera!==camera){
   this.surfaceDepth?.dispose();
   this.surfaceDepth=this.scene.enableDepthRenderer(camera,false,true,Texture.NEAREST_SAMPLINGMODE,true);
   this.depthCamera=camera;
   this.surfaceDepth.useOnlyInActiveCamera=true;
   const map=this.surfaceDepth.getDepthMap();
   // The main depth test still handles rocks, equipment and the astronaut.
   map.renderListPredicate=mesh=>!!mesh.metadata?.parameterizedTerrain||mesh.name.startsWith('sea-');
   this.material.setTexture('surfaceDepth',map);
  }
  this.surfaceDepth.enabled=true;
  const map=this.surfaceDepth.getDepthMap(),size=map.getSize();
  const width=engine.getRenderWidth(),height=engine.getRenderHeight();
  if(width!==size.width||height!==size.height)map.resize({width,height});
  this.material.setInt('hasSurfaceDepth',1);
 }
 update(camera:FreeCamera,frame:LocalFrame|null,time:number,quality:number,system:boolean,
   directions:readonly Vec3[],flux:readonly number[],colors:readonly Vec3[],sky:Vec3){
  const show=!system&&Number.isFinite(this.cloudTop)&&!!this.response;
  this.shadow=null;
  this.mesh.setEnabled(show&&this.visible);
  this.updateSurfaceDepth(camera,show&&this.visible&&!!frame);
  const engine=this.scene.getEngine(),caps=engine.getCaps();
  const Target=this.targetClass;
  const position=camera.position;
  const fixed=frame?localToEcef(frame,position.x,position.y,position.z):
   [position.x*this.radius/160,position.z*this.radius/160,position.y*this.radius/160] as Vec3;
  const cell=this.response?.cells[this.response.cell_id];
  const observerHeight=Math.hypot(...fixed)-this.radius;
  // Within the local column, small depth errors can expose rows of terrain
  // through the low-resolution cloud samples. Use the exact per-pixel ray.
  const inside=cell?.quality==='PARAMETERIZED'&&cell.bottom_agl_m!==undefined&&
    cell.top_agl_m!==undefined&&observerHeight>=cell.ground_m+cell.bottom_agl_m&&
    observerHeight<=cell.ground_m+cell.top_agl_m;
  const detached=!!Target&&!inside&&this.visible&&!!this.surfaceDepth?.enabled&&
    caps.textureFloatRender&&caps.textureHalfFloatRender&&caps.drawBuffersExtension;
  if(detached!==this.detached){
   this.detached=detached;
   this.material.setDefine('CLOUD_TARGET',detached);
   this.material.alphaMode=detached?Constants.ALPHA_DISABLE:Constants.ALPHA_COMBINE;
  }
  if(detached&&Target){
   this.volumeTarget??=new Target(this.scene,this.mesh,this.temporal);
   const depth=this.surfaceDepth!.getDepthMap();
   this.surfaceDepth!.enabled=false; // The active camera schedules depth before the cloud target.
   const scale=quality<=1?.75:.5;
   this.volumeTarget.update(camera,depth,Math.max(1,Math.ceil(engine.getRenderWidth()*scale)),
    Math.max(1,Math.ceil(engine.getRenderHeight()*scale)),
    this.response?.cloud_field_sha256+"/"+frame?.originEcef.join(","),time);
  }else this.volumeTarget?.hide();
  if(!show||!this.response)return;
  const vec=([x,y,z]:Vec3)=>new Vector3(x,y,z);
  const outer=1+(this.cloudTop+70)/this.radius;
  this.mesh.layerMask=detached?0:frame?0x0fffffff:0x10000000;
  this.material.setVector3('viewer',vec(fixed).scaleInPlace(1/this.radius));
  this.material.setFloat('sceneRadius',frame?this.radius:160);
  this.material.setFloat('inner',1+this.cloudBottom/this.radius);
  this.material.setFloat('outer',outer);
  this.material.setFloat('solidRadius',1+this.lowestGround/this.radius);
  const toFixed=(direction:Vector3)=>frame?
   vec(frame.east).scaleInPlace(direction.x).addInPlace(vec(frame.up).scaleInPlace(direction.y))
    .addInPlace(vec(frame.north).scaleInPlace(direction.z)):
   new Vector3(direction.x,direction.z,direction.y);
  const projection=camera.getProjectionMatrix().m;
  this.material.setVector3('rayRight',toFixed(camera.getDirection(Vector3.Right())).scaleInPlace(1/projection[0]!));
  this.material.setVector3('rayUp',toFixed(camera.getDirection(Vector3.Up())).scaleInPlace(1/projection[5]!));
  this.material.setVector3('rayForward',toFixed(camera.getDirection(Vector3.Forward())));
  this.material.setVector4('clipDepth',new Vector4(projection[10],projection[11],projection[14],projection[15]));
  const tier=quality<1?'Ultra':quality===1?'High':quality<2?'Medium':'Low';
  this.weatherAtlas(tier);
  this.uploadWeather();
  this.raySteps=tier==='Ultra'?256:tier==='High'?128:Math.max(16,qualityConfig.tiers[tier].ray_steps);
  this.grazingSteps=frame&&this.raySteps<=48?this.raySteps*2:this.raySteps;
  this.material.setInt('raySteps',this.raySteps);
  this.material.setInt('stepBudget',this.grazingSteps);
  this.material.setFloat('phaseTime',Math.max(0,time-this.response.coverage_s[0]));
  this.material.setFloat('pixelAngle',2*Math.tan(camera.fov/2)/this.scene.getEngine().getRenderHeight());
  const total=Math.max(1,flux.reduce((sum,p)=>sum+p,0));
  const weights=[0,1,2].map(i=>(flux[i]??0)/total) as Vec3;
  this.material.setVector3('lightPower',vec(weights));
  if(frame&&this.ready&&this.map&&quality!==2)this.shadow={
   radius:this.radius,top:this.cloudTop,bounds:this.map,weather:this.weather,directions,weights,
  };
  this.material.setVector3('skyFill',vec(sky).scaleInPlace(.28));
  for(let i=0;i<3;i++){
   this.material.setVector3('light'+i,vec(directions[i]??[0,0,0]));
   this.material.setVector3('starColor'+i,vec(colors[i]??[0,0,0]));
  }
 }
 get stats(){
  const local=this.response?.cells[this.response.cell_id];
  return {enabled:this.mesh.isEnabled(),topM:Number.isFinite(this.cloudTop)?this.cloudTop:null,raySteps:this.raySteps,grazingStepsMax:this.grazingSteps,
   textureSize:this.map?[this.map.getSize().width,this.map.getSize().height]:null,
   weatherTexture:this.ready?[this.weather.getSize().width,this.weather.getSize().height]:null,
   weatherVersion:CLOUD_WEATHER_VERSION,noiseTextureEdge:this.detailEdge,
   weatherQuality:this.atlasFailure??(this.ready?'READY':'PENDING'),
   weatherLimit:this.atlasLimit,
   weatherFormat:'R8 mipmapped',
   weatherBytesEstimate:Math.ceil(this.weather.getSize().width*this.weather.getSize().height*4/3),
   noiseBytesEstimate:Math.ceil(this.detailEdge**3*8/7),atlasAndUploadMs:this.atlasMs,
   atlasUploadCpuMs:this.atlasUploadCpuMs,atlasMipmapCpuMs:this.atlasMipmapCpuMs,
   lastAtlasUploadBytes:this.lastAtlasUploadBytes,uploadBudgetBytes:CloudVisual.uploadBudget,
   uploadRowsRemaining:this.upload?this.upload.height-this.upload.row:0,
   noiseAndUploadMs:this.noiseMs,computeMode:this.computeMode,computeAndReadbackMs:this.computeMs,lightSamplesPerStarMax:this.raySteps<=16?0:this.raySteps<=48?2:4,
   groundShadow:!!this.shadow,sceneDepthClipping:!!this.surfaceDepth?.enabled||this.detached,
   volumeTargetSize:this.volumeTarget?.size??null,
   volumeTargetHistory:!!this.volumeTarget?.history,
   localBottomM:local?.bottom_agl_m??null,localTopM:local?.top_agl_m??null,
   field:this.response?.cloud_field_sha256??null,quality:this.response?.column.quality??'UNAVAILABLE',
   wind:this.response?.wind.quality??'UNAVAILABLE',local:this.response?.cells[this.response.cell_id]?.quality??null};
 }
 setSelfShadow(enabled:boolean){this.material.setInt('selfShadow',Number(enabled));}
 setVolumeVisible(visible:boolean){this.visible=visible;}
 setDebugView(view:number){this.material.setInt('debugView',view);}
 dispose(){this.disposed=true;this.volumeTarget?.dispose();this.surfaceDepth?.dispose();this.worker?.terminate();this.upload?.texture?.dispose();this.weather.dispose();this.detail.dispose();this.phase?.dispose();
  this.winds?.dispose();this.map?.dispose();this.mesh.dispose(false,true)}
}
