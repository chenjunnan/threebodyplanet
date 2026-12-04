import { Bone } from '@babylonjs/core/Bones/bone';
import { Skeleton } from '@babylonjs/core/Bones/skeleton';
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import { blendPose, poseTarget, REST_POSE, type SuitPose } from './player-pose';
import type { PlayerMotion } from './player-motion';
import type { Vec3 } from './physics';
import { EquipmentVisual } from './art/equipment';
import { qualityName, type ArtQuality, type AssetManager } from './art/asset-manager';
import { SuitVisual } from './art/suit-visual';

type Group='shell'|'joint'|'trim'|'visor';

export class Astronaut {
  readonly root:TransformNode;
  private readonly fallback:TransformNode;
  private readonly animated:Bone[];
  private suit:SuitVisual|null=null;
  private requested:ArtQuality|null=null;
  private displayed:ArtQuality|null=null;
  private readonly angles=Vector3.Zero();
  private pose:SuitPose=[...REST_POSE];
  private cycle=0;
  readonly equipment:EquipmentVisual;
  private interaction=0;

  constructor(scene:Scene,private readonly assets:AssetManager){
    this.root=new TransformNode('expedition-astronaut',scene);
    this.fallback=new TransformNode('fallback-astronaut',scene);
    this.fallback.parent=this.root;
    const skeleton=new Skeleton('explorer-rig','explorer-rig',scene);
    const pivots=new Map<Bone,Vec3>();
    const bone=(name:string,parent:Bone|null,local:Vec3)=>{
      const b=new Bone(name,skeleton,parent,Matrix.Translation(...local));
      const base=parent?pivots.get(parent)!:[0,0,0];
      pivots.set(b,[base[0]!+local[0],base[1]!+local[1],base[2]!+local[2]]);
      return b;
    };
    const pelvis=bone('pelvis',null,[0,.94,0]);
    const chest=bone('chest',pelvis,[0,.22,0]);
    const head=bone('helmet',chest,[0,.49,0]);
    const material=(name:string,base:Vec3,shine:number)=>{
      const m=new StandardMaterial('suit-'+name,scene);
      m.diffuseColor.set(...base);m.specularColor.set(shine,shine,shine);m.specularPower=48;
      return m;
    };
    const surfaces:Record<Group,StandardMaterial>={
      shell:material('ceramic',[.84,.88,.93],.18),joint:material('flex',[.09,.13,.18],.10),
      trim:material('safety-orange',[.95,.31,.075],.24),visor:material('visor',[.065,.25,.36],.72),
    };
    const groups:Record<Group,Mesh[]>={shell:[],joint:[],trim:[],visor:[]};
    const add=(name:string,b:Bone,g:Group,offset:Vec3,size:Vec3,box=false)=>{
      const mesh=box?MeshBuilder.CreateBox(name,{size:1},scene):
        MeshBuilder.CreateSphere(name,{diameter:1,segments:12},scene);
      mesh.scaling.set(...size);
      mesh.position.set(...pivots.get(b)!).addInPlaceFromFloats(...offset);
      mesh.bakeCurrentTransformIntoVertices();
      const total=mesh.getTotalVertices(),indices=new Float32Array(total*4),weights=new Float32Array(total*4);
      for(let i=0;i<total;i++){indices[i*4]=b.getIndex();weights[i*4]=1}
      mesh.setVerticesData(VertexBuffer.MatricesIndicesKind,indices,false,4);
      mesh.setVerticesData(VertexBuffer.MatricesWeightsKind,weights,false,4);
      groups[g].push(mesh);
    };
    add('pelvic-shell',pelvis,'joint',[0,.02,0],[.49,.34,.34]);
    add('torso-shell',chest,'shell',[0,.14,0],[.62,.61,.39]);
    add('chest-plate',chest,'trim',[0,.20,.193],[.39,.19,.04],true);
    add('chest-instrument',chest,'joint',[.09,.21,.219],[.15,.09,.034],true);
    add('pack-mount',chest,'joint',[0,.16,-.22],[.34,.41,.06],true);
    add('neck-ring',head,'joint',[0,-.12,0],[.32,.15,.30]);
    add('helmet-shell',head,'shell',[0,.035,0],[.42,.42,.42]);
    add('visor',head,'visor',[0,.04,.135],[.35,.257,.228]);
    add('helmet-lamp',head,'trim',[.167,.10,.096],[.085,.073,.09],true);
    const thighs:Bone[]=[], calves:Bone[]=[], arms:Bone[]=[], forearms:Bone[]=[];
    for(const sign of [-1,1]){
      const thigh=bone('thigh-'+sign,pelvis,[sign*.145,-.06,0]);
      const calf=bone('calf-'+sign,thigh,[0,-.40,0]);
      const arm=bone('shoulder-'+sign,chest,[sign*.34,.34,0]);
      const forearm=bone('elbow-'+sign,arm,[sign*.035,-.28,0]);
      thighs.push(thigh);calves.push(calf);arms.push(arm);forearms.push(forearm);
      add('thigh',thigh,'shell',[0,-.18,0],[.245,.42,.26]);
      add('knee-flex',calf,'joint',[0,.01,0],[.202,.22,.24]);
      add('shin-shell',calf,'shell',[0,-.18,.01],[.205,.335,.23]);
      add('ankle-band',calf,'trim',[0,-.27,.012],[.197,.105,.225]);
      add('boot',calf,'joint',[0,-.383,.066],[.218,.18,.37]);
      add('shoulder-pad',arm,'trim',[sign*.028,-.037,0],[.226,.25,.274]);
      add('upper-arm',arm,'shell',[sign*.03,-.158,0],[.175,.29,.183]);
      add('forearm-gauntlet',forearm,'shell',[sign*.011,-.105,0],[.165,.264,.19]);
      add('glove',forearm,'joint',[sign*.024,-.253,.01],[.144,.153,.154]);
    }
    let rig:Mesh|null=null;
    for(const group of Object.keys(groups) as Group[]){
      const mesh=Mesh.MergeMeshes(groups[group],true,true);
      if(!mesh)throw Error('astronaut geometry generation failed');
      mesh.material=surfaces[group];mesh.skeleton=skeleton;
      mesh.numBoneInfluencers=1;mesh.parent=this.fallback;mesh.isPickable=false;
      // The authored bind-pose bounds leave enough room for all blended motions.
      mesh.alwaysSelectAsActiveMesh=true;rig??=mesh;
    }
    this.animated=[...thighs,...calves,...arms,...forearms,chest];
    this.equipment=new EquipmentVisual(scene,assets,rig!,{
      HEAD:{name:'socket_head',bone:head,position:[.09,.17,.13],orientation:[-.35,0,0]},
      CHEST:{name:'socket_chest',bone:chest,position:[0,.16,.22]},
      BACK:{name:'socket_back',bone:chest,position:[0,-.095,-.32],orientation:[0,Math.PI,0]},
      LEFT_HAND:{name:'socket_hand_l',bone:forearms[0]!,position:[-.025,-.253,.035]},
      RIGHT_HAND:{name:'socket_hand_r',bone:forearms[1]!,position:[.034,-.277,.045],orientation:[Math.PI*.63,0,Math.PI]},
      WRIST:{name:'socket_wrist',bone:forearms[0]!,position:[-.031,-.23,.07],orientation:[0,Math.PI*.5,0]},
      BELT:{name:'socket_belt',bone:pelvis,position:[.24,-.10,-.018],orientation:[.14,Math.PI*.46,0]},
      LEGS:{name:'socket_legs',bone:thighs[1]!,position:[.11,-.16,0]},
      FEET:{name:'socket_feet',bone:calves[1]!,position:[0,-.34,.09]},
    });
  }

  setQuality(quality:number){
    const tier=qualityName(quality);
    if(tier===this.requested)return;
    this.requested=tier;
    if(tier===this.displayed)return;
    void this.assets.instantiate('astronaut',tier,this.root).then(lease=>{
      if(!lease)return;
      if(this.root.isDisposed()||this.requested!==tier||this.displayed===tier){lease.release();return}
      const suit=new SuitVisual(lease);
      if(!suit.ready){suit.dispose();return}
      this.equipment.rebind(suit.sockets);
      this.suit?.dispose();
      this.suit=suit;
      this.displayed=tier;
      this.fallback.setEnabled(false);
    });
  }

  diagnostics(){return {tier:this.displayed??'fallback',...this.suit?.diagnostics()}}
  dispose(){this.equipment.dispose();this.suit?.dispose()}

  update(dt:number,motion:PlayerMotion,feet:Vector3,firstPerson:boolean,scanning:boolean,terminal:boolean,
    viewYaw:number,groundAt:(x:number,z:number)=>number,flying=false){
    this.root.setEnabled(!firstPerson||!!this.suit);
    this.root.position.copyFrom(feet);
    this.root.rotation.y=firstPerson?viewYaw:motion.heading;
    this.root.rotation.x=flying&&!firstPerson?.14:0;
    if(!flying&&!firstPerson&&motion.isGrounded){
      const sideX=Math.cos(motion.heading)*.16,sideZ=-Math.sin(motion.heading)*.16;
      const left=groundAt(feet.x-sideX,feet.z-sideZ),right=groundAt(feet.x+sideX,feet.z+sideZ);
      this.root.position.y+=(this.suit ? .025 : 0)+Math.min(.16,Math.max(0,left-feet.y,right-feet.y));
    }
    if(this.suit){this.suit.update(dt,motion,scanning,terminal,firstPerson);return}
    if(firstPerson)return;
    const moving=motion.state==='Walk'||motion.state==='Run';
    const stride=motion.state==='Run'?1.8:1.24;
    const cycles=moving?Math.min(3.5,motion.speed/stride):motion.state==='Turn'?1.8:.42;
    this.cycle=(this.cycle+dt*cycles*Math.PI*2)%(Math.PI*2);
    const target=poseTarget(motion.state,this.cycle);
    this.interaction+=(Number(scanning||terminal)-this.interaction)*-Math.expm1(-dt*9);
    const arm=scanning?5:4,elbow=scanning?7:6;
    target[arm]=target[arm]!*(1-this.interaction)-.58*this.interaction;
    target[elbow]=target[elbow]!*(1-this.interaction)-.95*this.interaction;
    this.pose=blendPose(this.pose,target,dt);
    for(let index=0;index<this.animated.length;index++){
      this.angles.set(this.pose[index]!,0,0);
      this.animated[index]!.setRotation(this.angles);
    }
  }
}
