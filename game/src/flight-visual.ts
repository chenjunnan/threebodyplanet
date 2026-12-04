import {FreeCamera} from '@babylonjs/core/Cameras/freeCamera';
import {DirectionalLight} from '@babylonjs/core/Lights/directionalLight';
import {HemisphericLight} from '@babylonjs/core/Lights/hemisphericLight';
import {Color3} from '@babylonjs/core/Maths/math.color';
import {Vector3} from '@babylonjs/core/Maths/math.vector';
import {RawTexture} from '@babylonjs/core/Materials/Textures/rawTexture';
import {Texture} from '@babylonjs/core/Materials/Textures/texture';
import {ShaderMaterial} from '@babylonjs/core/Materials/shaderMaterial';
import {StandardMaterial} from '@babylonjs/core/Materials/standardMaterial';
import {Mesh} from '@babylonjs/core/Meshes/mesh';
import {MeshBuilder} from '@babylonjs/core/Meshes/meshBuilder';
import {VertexData} from '@babylonjs/core/Meshes/mesh.vertexData';
import {TransformNode} from '@babylonjs/core/Meshes/transformNode';
import type {Scene} from '@babylonjs/core/scene';
import type {Body, Scenario, TrajectoryPoint} from './api';
import {interpolateSystem} from './flight';
import {angularDiameter,basisProject,GLOBE_RADIUS,inertialToFixedBasis,planetOccludes,
 STAR_IDS, type ObservationTarget} from './observation';
import {dot, length, localFrame, normalize, sub, type Vec3} from './physics';
import type {Site} from './player-motion';
import {qualityName,type ArtLease,type AssetManager} from './art/asset-manager';

const FLIGHT_LAYER=0x10000000;
const STAR_DISPLAY_DISTANCE=12000;
const BASE_FOV=1.05;
const asRender=([x,y,z]:Vec3)=>new Vector3(x,z,y);

interface SurfaceData {
 width:number; height:number; columns:number; pixels:Uint8Array; positions:Float32Array;
 uv:Float32Array; indices:Uint32Array;
}
interface OrbitView {
 system:boolean; navigationScale:boolean; target:ObservationTarget|null; zoom:number; tilt:number; dt:number;
}
export interface ObservedStar {
 body:Body; planetDistance:number; distance:number; flux:number; relativeSpeed:number|null;
 azimuth:number; elevation:number; blocked:boolean;
 screen:{x:number;y:number;outside:boolean};
}

export class FlightVisual {
 private readonly camera:FreeCamera;
 private readonly globe:Mesh;
 private readonly ground:StandardMaterial;
 private texture:RawTexture|null=null;
 private worker:Worker|null=null;
 private surfaceQuality=0;
 private readonly stars;
 private readonly halo;
 private readonly air:ShaderMaterial;
 private readonly spinAxis;
 private readonly observerMarker;
 private readonly priorFog:boolean;
 private readonly sky;
 private readonly forward=new Vector3();
 private previousSystem=false;
 ready=false;
 triangleCount=0;
 observedStars=0;
 navigation:ObservedStar[]=[];
 angularDiameterDeg=0;
 observerFixedM:Vec3=[0,0,0];

 constructor(private readonly scene:Scene, private readonly localCamera:FreeCamera,
  private readonly scenario:Scenario,bodies:Body[]){
  this.priorFog=scene.fogEnabled;
  this.sky=scene.clearColor.clone();
  this.camera=new FreeCamera('flight-observation-camera',new Vector3(0,0,20),scene);
  this.camera.layerMask=FLIGHT_LAYER;
  this.globe=new Mesh('scientific-terrain-globe',scene);
  this.globe.layerMask=FLIGHT_LAYER;
  this.ground=new StandardMaterial('global-regolith',scene);
  this.ground.specularColor.set(0,0,0);
  this.ground.maxSimultaneousLights=4;
  this.globe.material=this.ground;
  for(const light of scene.lights)light.excludeWithLayerMask|=FLIGHT_LAYER;
  const ambient=new HemisphericLight('globe-observation-fill',new Vector3(0,1,0),scene);
  ambient.groundColor.set(.18,.20,.25);ambient.intensity=.16;
  ambient.includedOnlyMeshes=[this.globe];
  this.halo=MeshBuilder.CreateSphere('atmosphere-observation-limb',{diameter:2*GLOBE_RADIUS,segments:96},scene);
  this.halo.layerMask=FLIGHT_LAYER;
  this.air=new ShaderMaterial('atmosphere-observation-material',scene,{
   vertexSource:`attribute vec3 position;
    uniform mat4 world, worldViewProjection;
    varying vec3 shell;
    void main(){shell=(world*vec4(position,1.)).xyz;gl_Position=worldViewProjection*vec4(position,1.);}`,
   fragmentSource:`precision highp float;
    varying vec3 shell;
    uniform vec3 viewer, lightDir, airTint;
    uniform float airStrength;
    void main(){
     vec3 normal=normalize(shell);
     float mu=dot(normal,normalize(viewer-shell));
     float daylight=smoothstep(-.28,.25,dot(normal,lightDir));
     float opacity=airStrength*(.018+.88*exp(-23.*mu*mu))*(.12+.88*daylight);
     gl_FragColor=vec4(airTint,opacity);
    }`,
  },{attributes:['position'],uniforms:['world','worldViewProjection','viewer','lightDir','airTint','airStrength'],
   needAlphaBlending:true});
  this.air.disableDepthWrite=true;
  this.air.setColor3('airTint',new Color3(.24,.40,.65));
  this.spinAxis=MeshBuilder.CreateLines('planet-spin-axis',{points:[new Vector3(0,-14,0),new Vector3(0,14,0)]},scene);
  this.spinAxis.color.set(.30,.65,.84);this.spinAxis.layerMask=FLIGHT_LAYER;
  this.observerMarker=MeshBuilder.CreateSphere('orbit-observer-marker',{diameter:2,segments:8},scene);
  const marker=new StandardMaterial('orbit-observer-material',scene);
  marker.disableLighting=true;marker.emissiveColor.set(.9,.55,.18);
  this.observerMarker.material=marker;this.observerMarker.layerMask=FLIGHT_LAYER;
  this.halo.material=this.air;
  this.halo.setEnabled(false);
  this.stars=bodies.filter(b=>STAR_IDS.some(id=>id===b.id)).map(body=>{
   const mesh=MeshBuilder.CreateSphere('archived-'+body.id,{diameter:2,segments:24},scene);
   mesh.layerMask=FLIGHT_LAYER;
   const material=new StandardMaterial('stellar-observation-'+body.id,scene);
   const temperature=body.luminosity_w&&body.radius_m>0?
    (body.luminosity_w/(4*Math.PI*body.radius_m**2*5.670374419e-8))**.25:null;
   material.disableLighting=true;
   const warmth=temperature===null?.5:Math.max(0,Math.min(1,(temperature-3300)/4000));
   material.emissiveColor.set(1,.68+.27*warmth,.43+.57*warmth);
   mesh.material=material;
   const lamp=new DirectionalLight('orbital-'+body.id,new Vector3(0,-1,0),scene);
   lamp.includedOnlyMeshes=[this.globe];lamp.diffuse.copyFrom(material.emissiveColor);
   return {body,mesh,lamp};
  });
  scene.activeCamera=localCamera;
 }

 prepare(quality:number){
  if(quality===this.surfaceQuality)return;
  this.surfaceQuality=quality;
  this.worker?.terminate();
  const worker=new Worker(new URL('./planet-surface.worker.ts',import.meta.url),{type:'module'});
  this.worker=worker;
  worker.onmessage=({data}:MessageEvent<SurfaceData>)=>{
   if(this.worker!==worker)return;
   const {positions,indices,uv,pixels,width,height,columns}=data;
   const geometry=new VertexData();
   geometry.positions=positions;geometry.indices=indices;geometry.uvs=uv;
   const normals=new Float32Array(positions.length);
   VertexData.ComputeNormals(positions,indices,normals);
   // The longitude seam and polar rows duplicate UV vertices.
   for(let line=0;line<=columns/2;line++){
    const a=line*(columns+1)*3,b=a+columns*3;
    const average=new Vector3(normals[a]!+normals[b]!,normals[a+1]!+normals[b+1]!,
     normals[a+2]!+normals[b+2]!).normalize();
    normals.set(average.asArray(),a);normals.set(average.asArray(),b);
   }
   for(let col=0;col<=columns;col++){
    normals.set([0,1,0],col*3);
    normals.set([0,-1,0],(columns/2*(columns+1)+col)*3);
   }
   geometry.normals=normals;
   geometry.applyToMesh(this.globe);
   this.triangleCount=indices.length/3;
   this.texture?.dispose();
   this.texture=RawTexture.CreateRGBATexture(pixels,width,height,this.scene,true,false,Texture.TRILINEAR_SAMPLINGMODE);
   this.texture.wrapU=Texture.WRAP_ADDRESSMODE;
   this.texture.wrapV=Texture.CLAMP_ADDRESSMODE;
   this.texture.anisotropicFilteringLevel=4;
   this.ground.diffuseTexture=this.texture;
   this.ready=true;
   worker.terminate();this.worker=null;
  };
  worker.onerror=(event)=>{
   console.error('Planet surface preparation failed',event.message);
   worker.terminate();
   if(this.worker===worker){this.worker=null;this.surfaceQuality=0}
  };
  worker.postMessage({scenario:this.scenario,quality});
 }

 render(site:Site,height:number,time:number,samples:readonly TrajectoryPoint[],view:OrbitView,
  axis:Vec3,omega:number,phase:number){
  const measured=interpolateSystem(samples,time);
  const planet=measured?.['planet-1'];
  const velocities=interpolateSystem(samples,time,'velocities_mps'),planetSpeed=velocities?.['planet-1'];
  const radius=this.scenario.radius_m;
  const units=GLOBE_RADIUS/radius;
  const entering=this.scene.activeCamera!==this.camera||view.system!==this.previousSystem;
  this.previousSystem=view.system;
  this.scene.activeCamera=this.camera;
  this.scene.clearColor.set(.003,.006,.013,1);
  this.scene.fogEnabled=false;

  const frame=localFrame(site.latitude,site.longitude,radius,height);
  this.observerFixedM=frame.originEcef;
  const basis=inertialToFixedBasis(axis,omega*time+phase);
  const targets=new Map(this.stars.flatMap(({body})=>{
   const position=measured?.[body.id];
   return planet&&position?[[body.id,basisProject(basis,sub(position,planet))] as const]:[];
  }));
  this.observedStars=targets.size;
  this.angularDiameterDeg=angularDiameter(radius,length(frame.originEcef))*180/Math.PI;
  const systemScale=460/Math.max(1,...Array.from(targets.values(),length));
  this.globe.scaling.setAll(view.system?(view.navigationScale?Math.max(5,radius*systemScale):radius*systemScale)/GLOBE_RADIUS:1);
  const airScale=this.scenario.atmospheric_optics?.scale_height_m??0;
  const atmosphere=Math.min(radius*.065,airScale*5);
  this.halo.setEnabled(!view.system&&this.scenario.pressure_pa>0&&atmosphere>0);
  this.halo.scaling.setAll(1+atmosphere/radius);
  this.air.setFloat('airStrength',Math.min(.57,.13*Math.log1p(this.scenario.pressure_pa/1000)));
  const sky=this.scenario.atmospheric_optics?.sky_display_srgb;
  if(sky)this.air.setColor3('airTint',new Color3(...sky));
  const opacity=Math.max(0,1-height/Math.max(1,atmosphere*2.4));
  if(!view.system&&sky&&opacity>0){
   this.scene.clearColor.set(.003+sky[0]*opacity*.35,.006+sky[1]*opacity*.35,.013+sky[2]*opacity*.35,1);
  }

  const up=asRender(frame.up);
  const east=asRender(frame.east),north=asRender(frame.north);
  const {x:pitch,y:yaw}=this.localCamera.rotation;
  let desired=east.scale(Math.sin(yaw)*Math.cos(pitch))
   .addInPlace(north.scale(Math.cos(yaw)*Math.cos(pitch))).subtractInPlace(up.scale(Math.sin(pitch)));
  const target=view.target&&targets.get(view.target);
  this.camera.fov=BASE_FOV/view.zoom;
  this.spinAxis.setEnabled(view.system&&view.navigationScale);
  this.observerMarker.setEnabled(view.system&&view.navigationScale);
  if(view.system){
   const planetScale=radius*systemScale;
   this.spinAxis.scaling.setAll(Math.max(5,planetScale)/5);
   // Keep the player direction readable on the navigation scale with an expanded marker.
   this.observerMarker.position.copyFrom(asRender(frame.up).scale(Math.max(8,length(frame.originEcef)*systemScale)));
   const elevation=Math.max(-1.4,Math.min(1.4,-pitch+view.tilt+.45));
   this.camera.position.set(1350*Math.cos(elevation)*Math.sin(yaw),
    1350*Math.sin(elevation),-1350*Math.cos(elevation)*Math.cos(yaw));
   this.camera.upVector.set(0,1,0);
   desired=(target?asRender(target).scale(systemScale):Vector3.Zero()).subtract(this.camera.position).normalize();
   this.camera.minZ=.5;this.camera.maxZ=2400;
  }else{
   this.camera.position.copyFrom(asRender(frame.originEcef).scale(units));
   this.camera.upVector.copyFrom(up);
   if(target)desired=asRender(sub(target,frame.originEcef)).normalize();
   if(view.target==='planet-1'){
    desired=up.scale(-Math.cos(view.tilt)).addInPlace(north.scale(Math.sin(view.tilt)));
    this.camera.upVector.copyFrom(north);
   }
   const distanceToTerrain=Math.max(0,height-this.scenario.parameters.relief_m)*units;
   this.camera.minZ=Math.max(.0002,distanceToTerrain*.18);
   this.camera.maxZ=Math.max(STAR_DISPLAY_DISTANCE+500,this.camera.position.length()+2*GLOBE_RADIUS);
  }
  if(entering||this.forward.lengthSquared()<.5)this.forward.copyFrom(desired);
  else {
   const factor=-Math.expm1(-view.dt*12);
   if(Vector3.Dot(this.forward,desired)<-.999){
    this.forward.addInPlace(this.camera.upVector.scale(factor)).normalize();
   }else Vector3.SlerpToRef(this.forward,desired,factor,this.forward);
  }
  if(Math.abs(Vector3.Dot(this.forward,this.camera.upVector))>.999)
   this.camera.upVector.copyFrom(view.system?new Vector3(1,0,0):north);
  this.camera.setTarget(this.camera.position.add(this.forward));

  this.navigation=[];
  this.air.setVector3('viewer',this.camera.position);
  this.camera.getViewMatrix();
  this.camera.getProjectionMatrix();
  const projection=this.camera.getTransformationMatrix();
  let strongest=0;
  for(const {body,mesh,lamp} of this.stars){
   const relative=targets.get(body.id);
   mesh.setEnabled(relative!==undefined);
   if(!relative){lamp.intensity=0;continue}
   const planetDistance=length(relative),fromObserver=sub(relative,frame.originEcef),distance=length(fromObserver);
   const direction=normalize(fromObserver);
   lamp.direction.copyFrom(asRender(normalize(relative)).negate());
   const flux=(body.luminosity_w??0)/(4*Math.PI*planetDistance**2);
   lamp.intensity=Math.min(2.4,flux/1000);
   if(flux>strongest){strongest=flux;this.air.setVector3('lightDir',lamp.direction.negate())}
   if(view.system){
    mesh.position.copyFrom(asRender(relative).scale(systemScale));
    mesh.scaling.setAll(view.navigationScale?Math.max(9,body.radius_m*systemScale):body.radius_m*systemScale);
   }else{
    // Radius is rescaled with distance so the perspective angular radius is invariant.
    mesh.position.copyFrom(this.camera.position.add(asRender(direction).scale(STAR_DISPLAY_DISTANCE)));
    mesh.scaling.setAll(body.radius_m/distance*STAR_DISPLAY_DISTANCE);
   }
   const toStar=mesh.position.subtract(this.camera.position);
   const behind=Vector3.Dot(toStar,this.forward)<=0;
   const point=Vector3.TransformCoordinates(mesh.position,projection);
   const limit=.83;
   let x=point.x*(behind?-1:1),y=point.y*(behind?-1:1);
   if(!Number.isFinite(x+y)||behind&&Math.hypot(x,y)<.001){x=0;y=limit}
   const extent=Math.max(Math.abs(x),Math.abs(y));
   const outside=behind||extent>limit;
   if(outside&&extent>0){x*=limit/extent;y*=limit/extent}
   const velocity=velocities?.[body.id];
   this.navigation.push({body,planetDistance,distance,
    relativeSpeed:velocity&&planetSpeed?length(sub(velocity,planetSpeed)):null,flux:(body.luminosity_w??0)/(4*Math.PI*distance**2),
    azimuth:(Math.atan2(dot(direction,frame.east),dot(direction,frame.north))*180/Math.PI+360)%360,
    elevation:Math.asin(Math.max(-1,Math.min(1,dot(direction,frame.up))))*180/Math.PI,
    blocked:planetOccludes(frame.originEcef,direction,radius,distance),screen:{x,y,outside}});
  }
 }

 local(){
  if(this.scene.activeCamera!==this.camera)return;
  this.scene.activeCamera=this.localCamera;
  this.scene.fogEnabled=this.priorFog;
  this.scene.clearColor.copyFrom(this.sky);
 }

 dispose(){this.worker?.terminate()}
}

/** Original GLB hardware uses the existing suit root and animation. */
export class JetpackVisual {
 readonly root:TransformNode;
 private readonly exhaust:TransformNode;
 private readonly model:TransformNode;
 private readonly flame:StandardMaterial;
 private lease:ArtLease|null=null;
 private quality='';
 private request=0;
 constructor(scene:Scene,suit:TransformNode,private readonly assets:AssetManager){
  this.root=new TransformNode('jetpack-modules',scene);this.root.parent=suit;
  this.model=new TransformNode('jetpack-asset-mount',scene);this.model.parent=this.root;
  this.model.position.set(0,.90,-.41);
  this.exhaust=new TransformNode('jetpack-exhaust',scene);this.exhaust.parent=this.root;
  this.flame=new StandardMaterial('jetpack-exhaust-light',scene);
  this.flame.disableLighting=true;this.flame.emissiveColor.set(.38,.72,1);this.flame.alpha=.68;
  for(const side of [-1,1]){
   const jet=MeshBuilder.CreateCylinder('jetpack-thrust',{height:.38,diameterTop:.075,diameterBottom:.008,tessellation:10},scene);
   jet.parent=this.exhaust;jet.position.set(side*.262,-.20,-.40);jet.material=this.flame;
  }
  this.exhaust.position.y=.90;
  this.update(false,false,false,0);
 }
 setQuality(scaling:number){
  const quality=qualityName(scaling);
  if(quality===this.quality)return;
  this.quality=quality;
  const request=++this.request;
  void this.assets.instantiate('suit-thruster',quality,this.model,false).then(lease=>{
   if(!lease)return;
   if(this.root.isDisposed()||request!==this.request){lease.release();return}
   this.lease?.release();this.lease=lease;
  });
 }
 update(active:boolean,thrust:boolean,vacuum:boolean,speed:number){
  this.root.setEnabled(active);this.exhaust.setEnabled(thrust);
  this.exhaust.scaling.setAll(vacuum?1.22:1);
  this.exhaust.scaling.y=(vacuum?1.2:.68)+Math.min(.95,speed/110);
  this.flame.emissiveColor.set(vacuum?.31:.55,vacuum?.60:.73,1);
 }
 dispose(){this.root.dispose();this.lease?.release()}
}
