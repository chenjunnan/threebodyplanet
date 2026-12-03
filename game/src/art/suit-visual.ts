import { AnimationGroup } from '@babylonjs/core/Animations/animationGroup';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { PlayerMotion } from '../player-motion';
import type { ArtLease } from './asset-manager';

const SOCKET_NAMES={
  HEAD:'head', CHEST:'chest', BACK:'back', LEFT_HAND:'hand_l', RIGHT_HAND:'hand_r',
  WRIST:'wrist', BELT:'belt', LEGS:'legs', FEET:'feet',
} as const;

export class SuitVisual {
  readonly sockets;
  private readonly arms;
  private readonly body;
  private readonly clips=new Map<string,AnimationGroup>();
  private readonly playing=new Map<AnimationGroup,{weight:number;elapsed:number}>();
  private active='idle';
  private readonly required=['idle','walk','run','turn','jump','air','land','scan','terminal'];

  constructor(readonly lease:ArtLease){
    const nodes=lease.entries.rootNodes.flatMap(root=>(root as TransformNode).getChildTransformNodes());
    const meshes=lease.entries.rootNodes.flatMap(root=>(root as TransformNode).getChildMeshes());
    this.arms=meshes.find(mesh=>mesh.name==='astronaut_view_arms');
    this.body=meshes.find(mesh=>mesh.name==='astronaut');
    this.arms?.setEnabled(false);
    this.sockets=Object.fromEntries(Object.entries(SOCKET_NAMES).map(([slot,name])=>[
      slot,nodes.find(node=>node.name==='socket_'+name),
    ])) as Record<keyof typeof SOCKET_NAMES,TransformNode>;
    for(const group of lease.entries.animationGroups){
      group.stop();
      this.clips.set(group.name,group);
    }
    for(const name of ['turn','jump','air','land','scan','terminal']){
      const clip=this.clips.get(name);
      if(clip)AnimationGroup.MakeAnimationAdditive(clip);
    }
  }

  get ready(){
    return !!this.arms&&!!this.body&&this.required.every(name=>this.clips.has(name))&&Object.values(this.sockets).every(Boolean);
  }

  update(dt:number,motion:PlayerMotion,scan:boolean,terminal:boolean,first:boolean){
    this.arms?.setEnabled(first&&(scan||terminal));
    this.body?.setEnabled(!first);
    const states={Idle:'idle',Walk:'walk',Run:'run',Turn:'turn',Jump:'jump',Fall:'air',Land:'land'};
    const state=states[motion.state];
    const base=state==='walk'||state==='run'?state:'idle';
    const body=this.clips.get(base)!;
    if(base!=='idle')body.speedRatio=Math.max(.32,Math.min(2.7,motion.speed/(base==='run'?2.1:1.26)));
    const action=scan?'scan':terminal?'terminal':state===base?'':state;
    const overlay=this.clips.get(action);
    this.active=action||state;
    for(const group of overlay?[body,overlay]:[body]){
      if(this.playing.has(group))continue;
      group.start(true,group.speedRatio);
      group.weight=0;
      this.playing.set(group,{weight:0,elapsed:0});
    }
    for(const [group,track] of this.playing){
      const requested=group===body||group===overlay;
      track.weight+=(Number(requested)-track.weight)*-Math.expm1(-dt*14);
      group.weight=track.weight;
      if(group.isAdditive&&group.isPlaying){
        track.elapsed+=dt;
        const fps=group.targetedAnimations[0]!.animation.framePerSecond;
        if(track.elapsed*fps>=group.to-group.from-.5){
          group.goToFrame(group.to-.5);
          group.pause();
        }
      }
      if(!requested&&track.weight<.012){
        group.stop();
        this.playing.delete(group);
      }
    }
  }

  diagnostics(){return {clip:this.active,triangles:this.lease.lod.triangle_count}}
  dispose(){
    this.lease.release();
  }
}
