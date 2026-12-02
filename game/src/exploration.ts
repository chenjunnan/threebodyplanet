import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import { geodeticUnit, sub, type Vec3 } from './physics';
import { moveOnSurface, type Site } from './player-motion';

const SCAN_RANGE_M=4.8;
const BEACON_RADIUS_M=.34;
const LIMIT=6;
interface Marker {
  site:Site; normal:Vec3; root:TransformNode; material:StandardMaterial; complete:boolean;
}

export class Exploration {
  private readonly markers:Marker[]=[];
  private focus:Marker|null=null;
  private active:Marker|null=null;
  private elapsed=0;
  private report='';
  constructor(private readonly scene:Scene,private readonly radius:number,site:Site){
    this.add(moveOnSurface(site,2.1,3.2,radius));
  }

  private add(site:Site){
    const root=new TransformNode('expedition-beacon',this.scene);
    const material=new StandardMaterial('beacon-light',this.scene);
    material.diffuseColor.set(.22,.40,.43);material.emissiveColor.set(.035,.095,.11);
    const stand=MeshBuilder.CreateCylinder('beacon-base',{height:.22,diameter:.59,tessellation:8},this.scene);
    const stem=MeshBuilder.CreateCylinder('beacon-mast',{height:1.19,diameter:.08,tessellation:8},this.scene);
    const head=MeshBuilder.CreateBox('beacon-sensor',{width:.28,height:.26,depth:.28},this.scene);
    stand.position.y=.13;stem.position.y=.69;head.position.y=1.33;head.rotation.y=Math.PI/4;
    for(const mesh of [stand,stem,head]){
      mesh.parent=root;mesh.material=material;mesh.isPickable=false;
    }
    this.markers.push({site,normal:geodeticUnit(site.latitude,site.longitude),root,material,complete:false});
  }

  place(site:Site,heading:number){
    if(this.markers.length>=LIMIT){this.report='已达到探索信标上限';return}
    const target=moveOnSurface(site,Math.sin(heading)*2.2,Math.cos(heading)*2.2,this.radius);
    if(this.blocked(target,.42))return;
    this.add(target);this.report='已放置探索信标';
  }

  blocked(site:Site,clearance:number){
    if(!this.markers.length)return false;
    const normal=geodeticUnit(site.latitude,site.longitude);
    return this.markers.some(marker=>Math.hypot(...sub(normal,marker.normal))*this.radius <
      BEACON_RADIUS_M+clearance);
  }

  blocksCamera(x:number,z:number){
    return this.markers.some(marker=>marker.root.isEnabled()&&
      Math.hypot(x-marker.root.position.x,z-marker.root.position.z)<.45);
  }

  interact(){
    if(!this.focus||this.active)return;
    if(this.focus.complete){this.report='探索信标已记录';return}
    this.active=this.focus;this.elapsed=0;this.report='';
  }

  tick(dt:number,feet:Vector3,point:(site:Site)=>Vec3,description:string){
    let nearest=SCAN_RANGE_M;
    this.focus=null;
    for(const marker of this.markers){
      const pos=point(marker.site);
      const distance=Math.hypot(pos[0]-feet.x,pos[1]-feet.y,pos[2]-feet.z);
      marker.root.setEnabled(distance<200);
      if(distance>=200)continue;
      marker.root.position.set(...pos);
      if(distance<nearest){nearest=distance;this.focus=marker}
    }
    for(const marker of this.markers){
      const color=marker===this.focus?[.08,.75,.92]:marker.complete?[.09,.37,.12]:[.025,.1,.12];
      marker.material.emissiveColor.set(color[0]!,color[1]!,color[2]!);
    }
    if(this.active){
      if(this.active!==this.focus){this.active=null;this.report='扫描中断：超出信标范围'}
      else {
        this.elapsed+=dt;
        if(this.elapsed<.75)return '扫描 '+Math.floor(this.elapsed/.75*100)+'%';
        this.active.complete=true;this.active=null;
        this.report='扫描完成 · '+description;
      }
    }
    return this.focus&&!this.focus.complete?'E 扫描探索信标':this.report;
  }

  get scanCount(){return this.markers.filter(marker=>marker.complete).length}
  get markerCount(){return this.markers.length}
}
