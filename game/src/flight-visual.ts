import {FreeCamera} from '@babylonjs/core/Cameras/freeCamera';
import {DirectionalLight} from '@babylonjs/core/Lights/directionalLight';
import {HemisphericLight} from '@babylonjs/core/Lights/hemisphericLight';
import {Color3} from '@babylonjs/core/Maths/math.color';
import {Vector3} from '@babylonjs/core/Maths/math.vector';
import {RawTexture} from '@babylonjs/core/Materials/Textures/rawTexture';
import {Texture} from '@babylonjs/core/Materials/Textures/texture';
import {FresnelParameters} from '@babylonjs/core/Materials/fresnelParameters';
import {StandardMaterial} from '@babylonjs/core/Materials/standardMaterial';
import {MeshBuilder} from '@babylonjs/core/Meshes/meshBuilder';
import {TransformNode} from '@babylonjs/core/Meshes/transformNode';
import {VertexBuffer} from '@babylonjs/core/Buffers/buffer';
import type {Scene} from '@babylonjs/core/scene';
import type {Body, Scenario, TrajectoryPoint} from './api';
import {interpolateSystem} from './flight';
import {geodeticUnit, length, normalize, sub, terrainHeight, type Vec3} from './physics';
import type {Site} from './player-motion';

const FLIGHT_LAYER=0x10000000;
const GLOBE_RADIUS=160;
export class FlightVisual {
  private readonly camera:FreeCamera;
  private readonly globe;
  private readonly stars;
  observedStars=0;
  private readonly halo;
  private readonly priorFog:boolean;
  private readonly sky;
  constructor(private readonly scene:Scene, private readonly localCamera:FreeCamera,
    private readonly scenario:Scenario,bodies:Body[]){
    this.priorFog=scene.fogEnabled;
    this.camera=new FreeCamera('flight-observation-camera',new Vector3(0,0,20),scene);
    this.camera.fov=1.05;this.camera.minZ=.04;this.camera.maxZ=50000;this.camera.layerMask=FLIGHT_LAYER;
    this.globe=MeshBuilder.CreateSphere('scientific-terrain-globe',{diameter:2*GLOBE_RADIUS,segments:80},scene);
    this.globe.layerMask=FLIGHT_LAYER;
    const vertices=this.globe.getVerticesData(VertexBuffer.PositionKind)!;
    const {parameters,radius_m,sea_level_m}=scenario;
    const heightFor=(up:Vec3)=>terrainHeight(up,scenario.terrain_modes,scenario.terrain_model,
      parameters.relief_m,parameters.terrain_shape_exponent);
    for(let i=0;i<vertices.length;i+=3){
      const up=normalize([vertices[i]!,vertices[i+2]!,vertices[i+1]!]);
      const ratio=1+heightFor(up)/radius_m;
      vertices[i]!*=ratio;vertices[i+1]!*=ratio;vertices[i+2]!*=ratio;
    }
    this.globe.setVerticesData(VertexBuffer.PositionKind,vertices);
    const width=320,height=160,heights=new Float64Array(width*height);
    for(let row=0;row<height;row++)for(let col=0;col<width;col++){
      heights[row*width+col]=heightFor(geodeticUnit(90-(row+.5)*180/height,-(col+.5)*360/width));
    }
    const pixels=new Uint8Array(width*height*4);
    const ice=(scenario.terrain_model.geology_profile?.condensed_ice_fraction??0)>.65;
    for(let row=0;row<height;row++)for(let col=0;col<width;col++){
      const i=row*width+col,h=heights[i]!;
      const east=heights[row*width+(col+1)%width]!-h;
      const south=heights[Math.min(height-1,row+1)*width+col]!-h;
      const tint=.85+Math.max(-.18,Math.min(.25,(h-sea_level_m)/parameters.relief_m*.25));
      const shaded=tint*(.95+Math.max(-.24,Math.min(.25,(east-south)/parameters.relief_m*2.8)));
      const water=!!scenario.has_surface_water&&h<sea_level_m;
      const base=water?(ice?[186,209,227]:[18,57,88]):
        ice?[146,155,161]:[136,112,84];
      const light=water?tint:shaded;
      pixels.set([...base.map(value=>Math.round(Math.min(255,value*light))),255],i*4);
    }
    const color=RawTexture.CreateRGBATexture(pixels,width,height,scene,true,false,
      Texture.TRILINEAR_SAMPLINGMODE);
    color.wrapU=Texture.WRAP_ADDRESSMODE;color.wrapV=Texture.CLAMP_ADDRESSMODE;
    this.globe.hasVertexAlpha=false;
    const ground=new StandardMaterial('global-regolith',scene);
    ground.specularColor.set(0,0,0);ground.maxSimultaneousLights=4;
    ground.diffuseTexture=color;this.globe.material=ground;
    for(const light of scene.lights)light.excludeWithLayerMask|=FLIGHT_LAYER;
    const ambient=new HemisphericLight('globe-observation-fill',new Vector3(0,1,0),scene);
    ambient.groundColor.set(.22,.23,.28);ambient.intensity=.22;
    ambient.includedOnlyMeshes=[this.globe];
    this.halo=MeshBuilder.CreateSphere('atmosphere-observation-limb',{diameter:GLOBE_RADIUS*2.009,segments:48},scene);
    this.halo.layerMask=FLIGHT_LAYER;
    const air=new StandardMaterial('atmosphere-observation-material',scene);
    air.disableLighting=true;air.emissiveColor.set(.20,.43,.68);air.alpha=.035;
    air.opacityFresnelParameters=new FresnelParameters({
      leftColor:new Color3(.18,.18,.18),rightColor:Color3.Black(),bias:0,power:4,
    });
    this.halo.material=air;
    this.stars=bodies.filter(b=>b.kind==='STAR').map((b,index)=>{
      const mesh=MeshBuilder.CreateSphere('archived-'+b.id,{diameter:2,segments:16},scene);
      mesh.layerMask=FLIGHT_LAYER;
      const material=new StandardMaterial('stellar-observation-'+b.id,scene);
      material.disableLighting=true;material.emissiveColor=new Color3(1,.76+index*.08,.56+index*.15);
      mesh.material=material;
      const lamp=new DirectionalLight('orbital-'+b.id,new Vector3(0,-1,0),scene);
      lamp.includedOnlyMeshes=[this.globe];lamp.diffuse.copyFrom(material.emissiveColor);
      return {body:b,mesh,lamp};
    });
    this.sky=scene.clearColor.clone();
    scene.activeCamera=localCamera;
  }
  render(site:Site,height:number,time:number,samples:readonly TrajectoryPoint[],system:boolean,
    axis:Vec3,omega:number,phase:number){
    const measured=interpolateSystem(samples,time);
    const planet=measured?.['planet-1'];
    const radius=this.scenario.radius_m;
    this.scene.activeCamera=this.camera;
    this.scene.clearColor.set(.003,.006,.013,1);
    this.scene.fogEnabled=false;
    const vec=([x,y,z]:Vec3)=>new Vector3(x,z,y);
    const normal=geodeticUnit(site.latitude,site.longitude);
    const spin=omega*time+phase;
    const pole=Vector3.FromArray(axis);
    const reference=Math.abs(axis[0])<.9?new Vector3(1,0,0):new Vector3(0,1,0);
    const x=reference.subtract(pole.scale(Vector3.Dot(reference,pole))).normalize();
    const y=Vector3.Cross(pole,x);
    const basisX=x.scale(Math.cos(spin)).addInPlace(y.scale(Math.sin(spin)));
    const basisY=Vector3.Cross(pole,basisX);
    const fixed=(direction:Vec3)=>{const v=Vector3.FromArray(direction);
      return vec([Vector3.Dot(v,basisX),Vector3.Dot(v,basisY),Vector3.Dot(v,pole)]);
    };
    this.observedStars=planet?this.stars.filter(({body})=>measured?.[body.id]).length:0;
    const largest=planet?Math.max(1,...this.stars.map(({body})=>
      length(sub(measured![body.id]!,planet)))):1;
    const systemScale=460/largest;
    this.globe.scaling.setAll(system?Math.max(5,radius*systemScale)/GLOBE_RADIUS:1);
    this.halo.setEnabled(!system&&this.scenario.pressure_pa>0);
    if(system){
      this.camera.fov=1.05;
      this.camera.position.set(680,860,-860);
      this.camera.upVector.set(0,1,0);this.camera.setTarget(Vector3.Zero());
    }else{
      const framing=2.2*Math.asin(radius/(radius+Math.max(0,height)));
      const adjust=Math.max(0,Math.min(1,(height/radius-.22)*8));
      this.camera.fov=1.05+adjust*Math.max(0,Math.min(1.86,framing)-1.05);
      const up=vec(normal);
      this.camera.position.copyFrom(up.scale(GLOBE_RADIUS*(1+height/radius)));
      const azimuth=site.longitude*Math.PI/180;
      const east=new Vector3(-Math.sin(azimuth),0,Math.cos(azimuth));
      const north=Vector3.Cross(east,up).normalize();
      const {x:pitch,y:yaw}=this.localCamera.rotation;
      const forward=east.scale(Math.sin(yaw)*Math.cos(pitch))
        .addInPlace(north.scale(Math.cos(yaw)*Math.cos(pitch))).subtractInPlace(up.scale(Math.sin(pitch)));
      const blend=Math.min(.98,Math.max(0,(height/radius-.011)*8));
      this.camera.upVector.copyFrom(up);
      this.camera.setTarget(this.camera.position.add(Vector3.Lerp(forward,up.negate(),blend)));
    }
    for(const {body,mesh,lamp} of this.stars){
      const relative=planet&&measured?.[body.id]?sub(measured[body.id]!,planet):null;
      mesh.setEnabled(relative!==null);
      if(!relative){lamp.intensity=0;continue}
      const distance=length(relative);
      lamp.direction.copyFrom(fixed(normalize(relative)).negate());
      lamp.intensity=Math.min(2.4,(body.luminosity_w??0)/(4*Math.PI*distance*distance*1000));
      if(system){
        mesh.position.copyFrom(fixed(relative).scale(systemScale));
        mesh.scaling.setAll(Math.max(9,body.radius_m*systemScale));
      }else{
        const position=fixed(relative).subtract(this.camera.position.scale(radius/GLOBE_RADIUS));
        mesh.position.copyFrom(this.camera.position.add(position.normalizeToNew().scale(12000)));
        mesh.scaling.setAll(body.radius_m/position.length()*12000);
      }
    }
  }
  local(){
    if(this.scene.activeCamera!==this.camera)return;
    this.scene.activeCamera=this.localCamera;
    this.scene.fogEnabled=this.priorFog;
    this.scene.clearColor.copyFrom(this.sky);
  }
}

/** Suit-mounted modules and separate exhaust markers for the presentation layer. */
export class JetpackVisual {
  readonly root:TransformNode;
  private readonly exhaust:TransformNode;
  constructor(scene:Scene,suit:TransformNode){
    this.root=new TransformNode('jetpack-modules',scene);this.root.parent=suit;
    this.exhaust=new TransformNode('jetpack-exhaust',scene);this.exhaust.parent=this.root;
    const metal=new StandardMaterial('jetpack-metal',scene);
    metal.diffuseColor.set(.28,.32,.36);metal.specularColor.set(.23,.25,.26);
    const flame=new StandardMaterial('jetpack-exhaust-light',scene);
    flame.disableLighting=true;flame.emissiveColor.set(.38,.72,1);flame.alpha=.78;
    for(const side of [-1,1]){
      const tank=MeshBuilder.CreateCylinder('jetpack-pressure-module',{height:.42,diameter:.13,tessellation:10},scene);
      tank.parent=this.root;tank.position.set(side*.27,1.20,-.31);tank.material=metal;
      const nozzle=MeshBuilder.CreateCylinder('jetpack-nozzle',{height:.12,diameterTop:.07,diameterBottom:.13,tessellation:10},scene);
      nozzle.parent=this.root;nozzle.position.set(side*.27,.96,-.31);nozzle.material=metal;
      const jet=MeshBuilder.CreateCylinder('jetpack-thrust',{height:.34,diameterTop:.078,diameterBottom:0,tessellation:8},scene);
      jet.parent=this.exhaust;jet.position.set(side*.27,.73,-.31);jet.material=flame;
    }
    this.update(false,false,false);
  }
  update(active:boolean,thrust:boolean,vacuum:boolean){
    this.root.setEnabled(active);this.exhaust.setEnabled(thrust);
    this.exhaust.scaling.z=vacuum?1.45:1;
  }
}
