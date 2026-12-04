import type { Animation } from '@babylonjs/core/Animations/animation';
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { PlayerMotion } from '../player-motion';
import type { ArtLease } from './asset-manager';

const SOCKET_NAMES={
  HEAD:'head', CHEST:'chest', BACK:'back', LEFT_HAND:'hand_l', RIGHT_HAND:'hand_r',
  WRIST:'wrist', BELT:'belt', LEGS:'legs', FEET:'feet',
} as const;

type MotionClip='idle'|'walk'|'run';
type ActionClip='turn'|'jump'|'air'|'land'|'scan'|'terminal';
type ClipName=MotionClip|ActionClip;

interface Track {target:TransformNode; animation:Animation}
interface Clip {
  from:number;
  to:number;
  framesPerSecond:number;
  tracks:Track[];
  rotations:Map<TransformNode,Animation>;
}

const STATES={
  Idle:'idle',Walk:'walk',Run:'run',Turn:'turn',Jump:'jump',Fall:'air',Land:'land',
} as const;
const REQUIRED:ClipName[]=['idle','walk','run','turn','jump','air','land','scan','terminal'];
const IDENTITY=Quaternion.Identity();

export class SuitVisual {
  readonly sockets;
  private readonly arms;
  private readonly body;
  private readonly hips;
  private readonly feet;
  private readonly clips=new Map<string,Clip>();
  private readonly referenceRotations=new Map<TransformNode,Quaternion>();
  private readonly delta=Quaternion.Identity();
  private readonly rotation=Quaternion.Identity();
  private base:MotionClip='idle';
  private baseTime=0;
  private action:ActionClip|null=null;
  private actionTime=0;

  constructor(readonly lease:ArtLease){
    const nodes=lease.entries.rootNodes.flatMap(root=>(root as TransformNode).getChildTransformNodes());
    const meshes=lease.entries.rootNodes.flatMap(root=>(root as TransformNode).getChildMeshes());
    this.arms=meshes.find(mesh=>mesh.name==='astronaut_view_arms');
    this.body=meshes.find(mesh=>mesh.name==='astronaut');
    this.hips=nodes.find(node=>node.name==='hips');
    this.feet=['foot_L','foot_R'].map(name=>nodes.find(node=>node.name===name));
    this.arms?.setEnabled(false);
    this.sockets=Object.fromEntries(Object.entries(SOCKET_NAMES).map(([slot,name])=>[
      slot,nodes.find(node=>node.name==='socket_'+name),
    ])) as Record<keyof typeof SOCKET_NAMES,TransformNode>;
    for(const group of lease.entries.animationGroups){
      group.stop();
      const tracks=group.targetedAnimations.flatMap(({target,animation})=>
        target instanceof TransformNode&&['position','scaling','rotationQuaternion'].includes(animation.targetProperty)
          ?[{target,animation}]:[]);
      const rotations=new Map(tracks.filter(({animation})=>animation.targetProperty==='rotationQuaternion')
        .map(({target,animation})=>[target,animation]));
      if(tracks.length&&group.to>group.from){
        this.clips.set(group.name,{from:group.from,to:group.to,
          framesPerSecond:tracks[0]!.animation.framePerSecond,tracks,rotations});
      }
    }
    const idle=this.clips.get('idle');
    if(idle)for(const [joint,animation] of idle.rotations){
      const rest:Quaternion=animation.evaluate(idle.from);
      this.referenceRotations.set(joint,rest.conjugate().normalize());
    }
  }

  get ready(){
    return !!this.arms&&!!this.body&&!!this.hips&&this.feet.every(Boolean)&&
      REQUIRED.every(name=>this.clips.has(name))&&Object.values(this.sockets).every(Boolean);
  }

  update(dt:number,motion:PlayerMotion,scan:boolean,terminal:boolean,first:boolean){
    this.arms?.setEnabled(first&&(scan||terminal));
    this.body?.setEnabled(!first);
    const state=STATES[motion.state];
    const base=state==='walk'||state==='run'?state:'idle';
    const action=scan?'scan':terminal?'terminal':
      state==='idle'||state==='walk'||state==='run'?null:state;
    if(this.base!==base){
      if(this.base==='idle'||base==='idle')this.baseTime=0;
      this.base=base;
    }
    if(action!==this.action){this.action=action;this.actionTime=0;}
    const loop=this.clips.get(base)!;
    const rate=base==='idle'?1:Math.max(.32,Math.min(2.7,motion.speed/(base==='run'?2.1:1.26)));
    // Advance from the same frame delta as player motion, without waiting on scene assets.
    this.baseTime=(this.baseTime+dt*rate) % ((loop.to-loop.from)/loop.framesPerSecond);
    const frame=loop.from+this.baseTime*loop.framesPerSecond;
    const overlay=action?this.clips.get(action):undefined;
    this.actionTime+=dt;
    const overlayFrame=overlay?Math.min(overlay.to,overlay.from+this.actionTime*overlay.framesPerSecond):0;
    const blend=-Math.expm1(-dt*22);

    for(const {target,animation} of loop.tracks){
      if(animation.targetProperty==='rotationQuaternion'){
        const sampled:Quaternion=animation.evaluate(frame);
        const overlayTrack=overlay?.rotations.get(target);
        const reference=this.referenceRotations.get(target);
        const rotation=target.rotationQuaternion;
        if(!rotation)continue;
        if(overlayTrack&&reference){
          // The authored action is an absolute local rotation. Apply only its delta
          // from idle so that a held final key cannot replace a leg's bind rotation.
          reference.multiplyToRef(overlayTrack.evaluate(overlayFrame) as Quaternion,this.delta);
          Quaternion.SlerpToRef(IDENTITY,this.delta,Math.min(1,this.actionTime/.10),this.delta);
          sampled.multiplyToRef(this.delta,this.rotation);
          Quaternion.SlerpToRef(rotation,this.rotation,blend,rotation);
        }else Quaternion.SlerpToRef(rotation,sampled,blend,rotation);
      }else{
        const vector=animation.targetProperty==='position'?target.position:target.scaling;
        Vector3.LerpToRef(vector,animation.evaluate(frame) as Vector3,blend,vector);
      }
    }
  }

  diagnostics(){
    const hips=this.hips?.getAbsolutePosition();
    const offset=(joint:TransformNode|undefined)=>
      hips&&joint?joint.getAbsolutePosition().subtract(hips).asArray():null;
    return {clip:this.action??this.base,triangles:this.lease.lod.triangle_count,
      feet:this.feet.map(offset),hands:[offset(this.sockets.LEFT_HAND),offset(this.sockets.RIGHT_HAND)],
      wrist:offset(this.sockets.WRIST),viewArms:this.arms?.isEnabled()??false};
  }

  dispose(){
    this.lease.release();
  }
}
