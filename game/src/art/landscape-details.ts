import '@babylonjs/core/Meshes/thinInstanceMesh';
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { Scene } from '@babylonjs/core/scene';
import type { Scenario } from '../api';
import { cubeTileAt, geodeticUnit, tileKey, type Vec3 } from '../physics';
import type { Site } from '../player-motion';
import type { SurfaceStyle } from '../surface-material';
import type { TerrainManager } from '../terrain-manager';
import { qualityName, type ArtLease, type AssetManager } from './asset-manager';
import { dressing, dressingLevel, type Detail } from './detail-positions';
import { geodesic } from '../expedition/poi';
import {dressingRadii,regionalDressing,type RegionalView} from './regional-dressing';
import { rockSurfaceHeight } from './rock-surface';

interface Bucket { lease:ArtLease;meshes:Mesh[];triangles:Float32Array;radius:number;top:number }
interface Rock {center:Vec3;cos:number;sin:number;scale:number;shape:Bucket}

export class LandscapeDetails {
  private readonly root:TransformNode;
  private readonly shadow:Mesh;
  private readonly shadowMaterial:StandardMaterial;
  private readonly opacity:RawTexture;
  private readonly buckets=new Map<string,Promise<Bucket|null>>();
  private collision:Rock[]=[];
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
  constructor(scene:Scene,private readonly manager:AssetManager,private readonly terrain:TerrainManager,
    private readonly scenario:Scenario,private readonly route:readonly Site[]){
    this.root=new TransformNode('regolith-decoration',scene);
    this.shadow=MeshBuilder.CreateGround('dressing-contact',{width:2,height:2},scene);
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
  get ready(){return this.completedRevision===this.revision}
  tick(site:Site,scaling:number,clearance:number,view:RegionalView){
    const quality=qualityName(scaling),r=this.scenario.radius_m;
    const n=geodeticUnit(site.latitude,site.longitude);
    const key=[tileKey(cubeTileAt(n,dressingLevel(r))),scaling,this.ice,this.melt,Math.floor(clearance/8),Math.round(view.yaw*3),Math.floor(Math.hypot(...view.velocity)/30),this.terrain.projectionVersion].join('/');
    if(key===this.key)return;
    this.key=key;const rev=++this.revision;
    const input={world:this.scenario.world_id,seed:this.scenario.parameters.seed,radiusM:r,center:site,quality,
      ice:this.ice,melted:this.melt,fracture:this.scenario.terrain_model.geology_profile?.indices.fracture,protectedRoute:this.route,waterLevelM:this.terrain.flooded?this.scenario.sea_level_m:null,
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
      if(rev!==this.revision)return;
      this.completedRevision=rev;
      for(const [id,pending] of this.buckets)if(!groups.has(id)){
        this.buckets.delete(id);
        void pending.then(bucket=>{
          if(!bucket)return;
          for(const mesh of bucket.meshes)mesh.dispose();
          bucket.lease.release();
        });
      }
      this.collision=[];this.sectors.clear();this.instances=0;this.loadedTriangles=0;
      for(const {id,points,bucket} of results){
        if(!bucket)continue;
        const matrices=new Float32Array(points.length*16);
        for(const [i,p] of points.entries()){
          matrices.set(this.transform(p,false).m,i*16);
          if(geodesic(site,p.site,r).distanceM<=110&&(!this.scenario.terrain_model.geology_profile||bucket.top*p.scale>.23)){
            const rock={center:this.position.asArray() as Vec3,cos:Math.cos(p.yaw),
              sin:Math.sin(p.yaw),scale:p.scale,shape:bucket};
            this.collision.push(rock);
            const [x,,z]=rock.center,reach=bucket.radius*p.scale+.5;
            for(let row=Math.floor((z-reach)/4);row<=Math.floor((z+reach)/4);row++){
              for(let col=Math.floor((x-reach)/4);col<=Math.floor((x+reach)/4);col++){
                const sector=col+'/'+row,items=this.sectors.get(sector)??[];
                items.push(rock);this.sectors.set(sector,items);
              }
            }
          }
        }
        for(const mesh of bucket.meshes){
          if(!id.startsWith('ice-'))mesh.material=this.terrain.rockMaterial;
          mesh.thinInstanceSetBuffer('matrix',matrices,16,true);mesh.setEnabled(true);
        }
        this.instances+=points.length;
        this.loadedTriangles+=points.length*bucket.lease.lod.triangle_count;
      }
      if(quality!=='low'&&this.instances){
        const visible=results.flatMap(({points,bucket})=>bucket?points.filter(p=>geodesic(site,p.site,r).distanceM<85):[]);
        const matrices=new Float32Array(visible.length*16);
        for(const [i,p] of visible.entries())matrices.set(this.transform(p,true).m,i*16);
        this.shadow.thinInstanceSetBuffer('matrix',matrices,16,true);this.shadow.setEnabled(true);
      }else this.shadow.setEnabled(false);
    });
  }
  private project(p:Detail){return this.terrain.project(p.site.latitude,p.site.longitude)}
  private transform(point:Detail,shadow:boolean){
    this.position.set(...this.project(point));
    const {x,y,z}=this.position;
    if(shadow)this.position.y+=.023;
    else{
      const reach=point.scale*.28;
      const low=Math.min(y,this.terrain.groundAt(x-reach,z),this.terrain.groundAt(x+reach,z),
        this.terrain.groundAt(x,z-reach),this.terrain.groundAt(x,z+reach));
      this.position.y-=Math.max(.035,point.scale*.105)+Math.min(y-low,point.scale*.28);
    }
    this.scaling.set(point.scale,point.scale,point.scale);
    if(shadow){
      this.scaling.set(point.scale*.69,1,point.scale*.58);
      const dx=this.terrain.groundAt(x+.5,z)-y,dz=this.terrain.groundAt(x,z+.5)-y;
      Quaternion.RotationYawPitchRollToRef(0,-Math.atan2(dz,.5),Math.atan2(dx,.5),this.rotate);
    }else Quaternion.RotationYawPitchRollToRef(point.yaw,0,0,this.rotate);
    Matrix.ComposeToRef(this.scaling,this.rotate,this.position,this.matrix);
    return this.matrix;
  }
  private async load(key:string){
    const [id,lod]=key.split('/') as [string,ReturnType<typeof qualityName>];
    const lease=await this.manager.instantiate(id,lod,this.root,false);
    if(!lease||this.root.isDisposed()){lease?.release();return null}
    const meshes:Mesh[]=[],triangles:number[]=[];
    let radius=0,top=0;
    for(const node of lease.entries.rootNodes)for(const child of (node as TransformNode).getChildMeshes()){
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
        radius=Math.max(radius,Math.hypot(x,z));top=Math.max(top,y);
        triangles.push(x,y,z);
      }
    }
    return {lease,meshes,triangles:Float32Array.from(triangles),radius,top};
  }
  private topAt(x:number,z:number,radius=0){
    let highest=-Infinity;
    const sector=this.sectors.get(Math.floor(x/4)+'/'+Math.floor(z/4));
    for(const {center,cos,sin,scale,shape} of sector??[]){
      const dx=x-center[0],dz=z-center[2],reach=shape.radius*scale+radius;
      if(Math.abs(dx)>reach||Math.abs(dz)>reach||dx*dx+dz*dz>reach*reach)continue;
      const u=(cos*dx-sin*dz)/scale,v=(sin*dx+cos*dz)/scale;
      const height=rockSurfaceHeight(shape.triangles,u,v,radius/scale);
      highest=Math.max(highest,center[1]+height*scale);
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
  stats(){return {instances:this.instances,triangles:this.loadedTriangles,colliders:this.collision.length,regionalDistanceBins:[...this.distanceBins],radiiM:this.radii}}
  dispose(){
    this.revision++;this.root.dispose();this.shadow.dispose();this.shadowMaterial.dispose();this.opacity.dispose();
    for(const request of this.buckets.values())void request.then(bucket=>bucket?.lease.release());
    this.buckets.clear();this.sectors.clear();
  }
}
