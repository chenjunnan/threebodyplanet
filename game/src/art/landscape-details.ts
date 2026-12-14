import '@babylonjs/core/Meshes/thinInstanceMesh';
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { Scene } from '@babylonjs/core/scene';
import type { Scenario } from '../api';
import { cubeTileAt, dot, ecefToLocal, geodeticUnit, tileKey, type LocalFrame, type Vec3 } from '../physics';
import type { Site } from '../player-motion';
import type { SurfaceStyle } from '../surface-material';
import type { TerrainManager } from '../terrain-manager';
import { qualityName, type ArtLease, type AssetManager } from './asset-manager';
import { dressing, dressingLevel, type Detail } from './detail-positions';
import { geodesic } from '../expedition/poi';
import {dressingRadii,regionalDressing,type RegionalView} from './regional-dressing';
import { rockSurfaceHeight } from './rock-surface';
import { contactTranslation, footprintSlope, rockTilt } from './rock-placement';
import rockContacts from './rock-contacts.json';

interface Bucket { lease:ArtLease;meshes:Mesh[];triangles:Float32Array;top:number }
interface Rock {center:Vec3;reach:number;triangles:Float32Array}
interface Placement {matrix:Matrix;contacts:number;tilt:number;gap:number;shape?:Bucket;rock?:Rock}

export class LandscapeDetails {
  private readonly root:TransformNode;
  private readonly shadow:Mesh;
  private readonly shadowMaterial:StandardMaterial;
  private readonly opacity:RawTexture;
  private readonly buckets=new Map<string,Promise<Bucket|null>>();
  private collision:Rock[]=[];
  private activeCollision:{placement:Placement;bucket:Bucket}[]=[];
  private placements=new Map<string,Placement|null>();
  private placementProjection=-1;
  private placementFlooded:boolean;
  private placementFrame:LocalFrame;
  private displayedFrame:LocalFrame;
  private readonly reprojection=Matrix.Identity();
  private readonly rootRotation=Quaternion.Identity();
  private contactStats={fitted:0,rejected:0,maxTiltDeg:0,maxGapM:0};
  private readonly sectors=new Map<string,Rock[]>();
  private key='';
  private revision=0;
  private instances=0;
  private loadedTriangles=0;
  private ice=false;
  private melt=false;
  private readonly matrix=Matrix.Identity();
  private readonly position=new Vector3();
  private readonly scaling=new Vector3();
  private readonly rotate=Quaternion.Identity();
  private readonly tilt=Quaternion.Identity();
  private readonly contactPosition=new Vector3();
  constructor(scene:Scene,private readonly manager:AssetManager,private readonly terrain:TerrainManager,
    private readonly scenario:Scenario,private readonly route:readonly Site[]){
    this.root=new TransformNode('regolith-decoration',scene);
    this.root.rotationQuaternion=this.rootRotation;
    this.placementFrame=this.displayedFrame=terrain.renderFrame;
    this.placementFlooded=terrain.flooded;
    this.shadow=MeshBuilder.CreateGround('dressing-contact',{width:2,height:2},scene);
    this.shadow.parent=this.root;
    this.shadow.isPickable=false;this.shadow.setEnabled(false);
    this.shadowMaterial=new StandardMaterial('dressing-contact',scene);
    this.shadowMaterial.disableLighting=true;this.shadowMaterial.diffuseColor.set(0,0,0);
    this.shadowMaterial.emissiveColor.set(0,0,0); this.shadowMaterial.backFaceCulling=false;this.shadowMaterial.zOffset=-1;
    const pixels=new Uint8Array(32*32*4);
    for(let i=0;i<32*32;i++){
      const dist=Math.hypot((i%32+ .5)/16-1,(Math.floor(i/32)+ .5)/16-1);
      pixels[i*4+3]=Math.round(166*Math.max(0,1-dist)**1.85);
    }
    this.opacity=RawTexture.CreateRGBATexture(pixels,32,32,scene,false,false);
    this.opacity.hasAlpha=true;this.shadowMaterial.opacityTexture=this.opacity;
    this.shadow.material=this.shadowMaterial;
  }
  style(style:SurfaceStyle){this.ice=style.ice>.21;this.melt=style.magma>.21}
  private distanceBins=[0,0,0,0];
  private radii:number[]=[];
  private completedRevision=0;
  get ready(){return this.completedRevision===this.revision&&this.placementProjection===this.terrain.projectionVersion}
  tick(site:Site,scaling:number,clearance:number,view:RegionalView){
    this.reproject();
    const quality=qualityName(scaling),r=this.scenario.radius_m;
    const n=geodeticUnit(site.latitude,site.longitude);
    const projection=this.terrain.projectionVersion;
    const key=[tileKey(cubeTileAt(n,dressingLevel(r))),scaling,this.ice,this.melt,Math.floor(clearance/8),Math.round(view.yaw*3),Math.floor(Math.hypot(...view.velocity)/30),projection].join('/');
    if(key===this.key)return;
    this.key=key;const rev=++this.revision;
    const input={world:this.scenario.world_id,seed:this.scenario.parameters.seed,radiusM:r,center:site,quality,
      ice:this.ice,melted:this.melt,coldRockPrior:this.scenario.rock_distribution_prior,
      localWaterLevel:(point:Site)=>this.terrain.waterLevelAt(point.latitude,point.longitude),fracture:this.scenario.terrain_model.geology_profile?.indices.fracture,protectedRoute:this.route,waterLevelM:this.terrain.flooded?this.scenario.sea_level_m:null,
      elevation:(point:Site)=>this.terrain.elevation(point.latitude,point.longitude)};
    const regional=regionalDressing(input,scaling,clearance,this.scenario.terrain_contract_sha256,view);
    const clip=dressing(input).concat(regional.filter(p=>this.terrain.hasCover(p.site.latitude,p.site.longitude)));
    this.distanceBins.fill(0);
    this.radii=dressingRadii(clearance,scaling);
    const groups=new Map<string,Detail[]>();
    for(const p of clip){
      const distance=geodesic(site,p.site,r).distanceM;
      if(p.id.startsWith('regional/')){
       const bin=distance<100?0:distance<500?1:distance<1500?2:3;
       this.distanceBins[bin]=this.distanceBins[bin]!+1;
      }
      const lod=quality==='high'&&distance<27?'high':quality==='low'||distance>59?'low':'medium';
      const id=p.asset+'/'+lod,entries=groups.get(id)??[];
      entries.push(p);groups.set(id,entries);
    }
    void Promise.all([...groups].map(async ([id,points])=>{
      let request=this.buckets.get(id);
      if(!request){request=this.load(id);this.buckets.set(id,request);}
      return {id,points,bucket:await request};
    })).then(results=>{
      if(rev!==this.revision||projection!==this.terrain.projectionVersion)return;
      this.completedRevision=rev;
      for(const [id,pending] of this.buckets)if(!groups.has(id)){
        this.buckets.delete(id);
        void pending.then(bucket=>{
          if(!bucket)return;
          for(const mesh of bucket.meshes)mesh.dispose();
          bucket.lease.release();
        });
      }
      this.collision=[];this.activeCollision=[];this.sectors.clear();this.instances=0;this.loadedTriangles=0;
      if(this.placementFlooded!==this.terrain.flooded){
        this.placements.clear();
        this.placementFlooded=this.terrain.flooded;
      }
      if(this.placementFrame!==this.displayedFrame){
        for(const placement of this.placements.values())if(placement){
          placement.matrix.multiplyToRef(this.reprojection,placement.matrix);
          placement.rock=undefined;
        }
        this.placementFrame=this.displayedFrame;
        Matrix.IdentityToRef(this.reprojection);
        this.root.position.setAll(0);
        this.rootRotation.set(0,0,0,1);
      }
      this.placementProjection=projection;
      const previous=this.placements;
      this.placements=new Map();
      this.contactStats={fitted:0,rejected:0,maxTiltDeg:0,maxGapM:0};
      for(const {id,points,bucket} of results){
        if(!bucket)continue;
        const matrices=new Float32Array(points.length*16);
        let count=0;
        for(const p of points){
          const placementKey=p.id+"/"+p.asset;
          const placement=previous.has(placementKey)?previous.get(placementKey)!:this.placeRock(p);
          this.placements.set(placementKey,placement);
          if(!placement){this.contactStats.rejected++;continue}
          if(placement.contacts){
            this.contactStats.fitted++;
            this.contactStats.maxTiltDeg=Math.max(this.contactStats.maxTiltDeg,placement.tilt*180/Math.PI);
            this.contactStats.maxGapM=Math.max(this.contactStats.maxGapM,placement.gap);
          }
          matrices.set(placement.matrix.m,count++*16);
          if(geodesic(site,p.site,r).distanceM<=110&&(!this.scenario.terrain_model.geology_profile||bucket.top*p.scale>.23)){
            const rock=placement.shape===bucket&&placement.rock?placement.rock:this.rockCollider(placement.matrix,bucket);
            placement.rock=rock;placement.shape=bucket;
            this.activeCollision.push({placement,bucket});
            this.indexRock(rock);
          }
        }
        for(const mesh of bucket.meshes){
          if(!id.startsWith('ice-'))mesh.material=this.terrain.rockMaterial;
          mesh.thinInstanceSetBuffer('matrix',matrices.subarray(0,count*16),16,true);mesh.setEnabled(count>0);
        }
        this.instances+=count;
        this.loadedTriangles+=count*bucket.lease.lod.triangle_count;
      }
      if(quality!=='low'&&this.instances){
        const visible=results.flatMap(({points,bucket})=>bucket?points.filter(p=>this.placements.get(p.id+"/"+p.asset)&&geodesic(site,p.site,r).distanceM<85):[]);
        const matrices=new Float32Array(visible.length*16);
        for(const [i,p] of visible.entries())matrices.set(this.shadowTransform(p).m,i*16);
        this.shadow.thinInstanceSetBuffer('matrix',matrices,16,true);this.shadow.setEnabled(true);
      }else this.shadow.setEnabled(false);
    });
  }
  private reproject(){
    const current=this.terrain.renderFrame;
    if(current===this.displayedFrame)return;
    if(!this.placements.size){
      this.placementFrame=this.displayedFrame=current;
      return;
    }
    const from=this.placementFrame;
    const [x,y,z]=ecefToLocal(current,from.originEcef);
    // Move the committed thin instances and their colliders through the same
    // change of basis while the new dressing selection is being loaded.
    Matrix.FromValuesToRef(
      dot(from.east,current.east),dot(from.east,current.up),dot(from.east,current.north),0,
      dot(from.up,current.east),dot(from.up,current.up),dot(from.up,current.north),0,
      dot(from.north,current.east),dot(from.north,current.up),dot(from.north,current.north),0,
      x,y,z,1,this.reprojection,
    );
    this.reprojection.decompose(undefined,this.rootRotation,this.root.position);
    this.displayedFrame=current;
    this.collision=[];this.sectors.clear();
    for(const {placement,bucket} of this.activeCollision){
      this.indexRock(this.rockCollider(placement.matrix.multiply(this.reprojection),bucket));
    }
  }
  private indexRock(rock:Rock){
    this.collision.push(rock);
    const [x,,z]=rock.center,reach=rock.reach+.5;
    for(let row=Math.floor((z-reach)/4);row<=Math.floor((z+reach)/4);row++){
      for(let col=Math.floor((x-reach)/4);col<=Math.floor((x+reach)/4);col++){
        const sector=col+'/'+row,items=this.sectors.get(sector)??[];
        items.push(rock);this.sectors.set(sector,items);
      }
    }
  }
  private project(p:Detail){return this.terrain.project(p.site.latitude,p.site.longitude)}
  private shadowTransform(point:Detail){
    this.position.set(...this.project(point));
    const {x,y,z}=this.position;
    this.position.y+=.023;
    this.scaling.set(point.scale*.69,1,point.scale*.58);
    const dx=this.terrain.groundAt(x+.5,z)-y,dz=this.terrain.groundAt(x,z+.5)-y;
    Quaternion.RotationYawPitchRollToRef(0,-Math.atan2(dz,.5),Math.atan2(dx,.5),this.rotate);
    Matrix.ComposeToRef(this.scaling,this.rotate,this.position,this.matrix);
    return this.matrix;
  }
  private placeRock(point:Detail):Placement|null{
    this.position.set(...this.project(point));
    const {x,y,z}=this.position;
    this.scaling.setAll(point.scale);
    Quaternion.RotationYawPitchRollToRef(point.yaw,0,0,this.rotate);
    if(!this.scenario.terrain_model.geology_profile){
      // Legacy expedition routes already contain fixed, authored clearances.
      const reach=point.scale*.28;
      const low=Math.min(y,this.terrain.groundAt(x-reach,z),this.terrain.groundAt(x+reach,z),
        this.terrain.groundAt(x,z-reach),this.terrain.groundAt(x,z+reach));
      this.position.y-=Math.max(.035,point.scale*.105)+Math.min(y-low,point.scale*.28);
      return {matrix:Matrix.Compose(this.scaling,this.rotate,this.position),contacts:0,tilt:0,gap:0};
    }
    const anchors=(rockContacts as Record<string,number[][]>)[point.asset];
    if(!anchors){
      this.position.y-=point.scale*.10;
      return {matrix:Matrix.Compose(this.scaling,this.rotate,this.position),contacts:0,tilt:0,gap:0};
    }
    const contact=this.contactPosition;
    const footprint=anchors.map(anchor=>{
      contact.set(anchor[0]!,anchor[1]!,anchor[2]!).scaleInPlace(point.scale).rotateByQuaternionToRef(this.rotate,contact);
      return [contact.x,this.terrain.groundAt(x+contact.x,z+contact.z)-y,contact.z] as Vec3;
    });
    const [dx,dz]=footprintSlope(footprint);
    const alignment=point.asset.startsWith('spire')?.25:point.scale>1.35?.65:.90;
    const angle=rockTilt(dx,dz,alignment,35*Math.PI/180);
    if(angle>1e-6){
      const axis=new Vector3(-dz,0,dx).normalize();
      Quaternion.RotationAxisToRef(axis,angle,this.tilt);
      this.tilt.multiplyToRef(this.rotate,this.rotate);
    }
    const offsets=anchors.map(anchor=>{
      contact.set(anchor[0]!,anchor[1]!,anchor[2]!).scaleInPlace(point.scale).rotateByQuaternionToRef(this.rotate,contact);
      return this.terrain.groundAt(x+contact.x,z+contact.z)-y-contact.y;
    });
    const fit=contactTranslation(offsets,point.scale);
    if(!fit.accepted)return null;
    this.position.y+=fit.translation;
    return {matrix:Matrix.Compose(this.scaling,this.rotate,this.position),contacts:anchors.length,tilt:angle,gap:fit.largestGap};
  }
  private rockCollider(matrix:Matrix,bucket:Bucket):Rock{
    const center=matrix.getTranslation().asArray() as Vec3,m=matrix.m,source=bucket.triangles;
    const triangles=new Float32Array(source.length);
    let reach=0;
    for(let i=0;i<source.length;i+=3){
      const x=source[i]!,y=source[i+1]!,z=source[i+2]!;
      const east=x*m[0]!+y*m[4]!+z*m[8]!,north=x*m[2]!+y*m[6]!+z*m[10]!;
      triangles[i]=east;triangles[i+1]=x*m[1]!+y*m[5]!+z*m[9]!;triangles[i+2]=north;
      reach=Math.max(reach,east*east+north*north);
    }
    return {center,reach:Math.sqrt(reach),triangles};
  }
  private async load(key:string){
    const [id,lod]=key.split('/') as [string,ReturnType<typeof qualityName>];
    const lease=await this.manager.instantiate(id,lod,this.root,false);
    if(!lease||this.root.isDisposed()){lease?.release();return null}
    const meshes:Mesh[]=[],triangles:number[]=[];
    let top=0;
    for(const node of lease.entries.rootNodes){
      const source=node as TransformNode;
      // Bake the imported model in asset space, even when the display root
      // is temporarily carrying the previous placement frame.
      source.parent=null;
      for(const child of source.getChildMeshes()){
        if(!(child instanceof Mesh)||!child.getTotalVertices())continue;
        child.computeWorldMatrix(true);child.makeGeometryUnique();child.bakeTransformIntoVertices(child.getWorldMatrix());
        child.parent=this.root;child.rotationQuaternion=null;child.rotation.setAll(0);
        child.position.setAll(0);child.scaling.setAll(1);child.setEnabled(false);
        // Rock vertex colours are opaque occlusion values, including in instanced draws.
        child.hasVertexAlpha=false;
        meshes.push(child);
        const vertices=child.getVerticesData('position')!;
        for(const index of child.getIndices()!){
          const x=vertices[index*3]!,z=vertices[index*3+2]!;
          const y=vertices[index*3+1]!;
          top=Math.max(top,y);
          triangles.push(x,y,z);
        }
      }
    }
    return {lease,meshes,triangles:Float32Array.from(triangles),top};
  }
  private topAt(x:number,z:number,radius=0){
    this.reproject();
    let highest=-Infinity;
    const sector=this.sectors.get(Math.floor(x/4)+'/'+Math.floor(z/4));
    for(const {center,reach,triangles} of sector??[]){
      const dx=x-center[0],dz=z-center[2],limit=reach+radius;
      if(dx*dx+dz*dz>limit*limit)continue;
      highest=Math.max(highest,center[1]+rockSurfaceHeight(triangles,dx,dz,radius));
    }
    return highest;
  }
  support(site:Site,terrainHeight:number){
    const [x,y,z]=this.terrain.project(site.latitude,site.longitude,terrainHeight);
    return terrainHeight+Math.max(0,this.topAt(x,z)-y);
  }
  blocked(site:Site,radius:number,feetHeight:number){
    const [x,y,z]=this.terrain.project(site.latitude,site.longitude,feetHeight);
    return this.topAt(x,z,radius)>y+.025;
  }
  groundAt(x:number,z:number){return Math.max(this.terrain.groundAt(x,z),this.topAt(x,z))}
  blocksCamera(x:number,z:number,y:number){return this.topAt(x,z,.21)>y-.15}
  stats(){return {instances:this.instances,triangles:this.loadedTriangles,colliders:this.collision.length,regionalDistanceBins:[...this.distanceBins],radiiM:this.radii,contacts:this.contactStats}}
  dispose(){
    this.revision++;this.root.dispose();this.shadow.dispose();this.shadowMaterial.dispose();this.opacity.dispose();
    for(const request of this.buckets.values())void request.then(bucket=>bucket?.lease.release());
    this.buckets.clear();this.sectors.clear();
  }
}
