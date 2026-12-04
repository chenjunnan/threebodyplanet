import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import type { Bone } from '@babylonjs/core/Bones/bone';
import { qualityName, type ArtQuality, type AssetManager } from './asset-manager';
import { DeviceVisual, nominalDevice } from './device';

export type EquipmentSlot='HEAD'|'CHEST'|'BACK'|'LEFT_HAND'|'RIGHT_HAND'|'WRIST'|'BELT'|'LEGS'|'FEET';
export interface EquipmentSocket {name:string;bone:Bone;position:[number,number,number];orientation?:[number,number,number]}
interface Mount {anchor:TransformNode;device:DeviceVisual|null;id:string;quality:ArtQuality;revision:number}
const mounts:Partial<Record<EquipmentSlot,string>>={BACK:'life-support',WRIST:'wrist',HEAD:'lamp',BELT:'scanner'};

export class EquipmentVisual {
  private readonly fallbackSockets=new Map<EquipmentSlot,TransformNode>();
  private sockets=this.fallbackSockets;
  private readonly slots=new Map<EquipmentSlot,Mount>();
  private quality:ArtQuality='medium';
  private available=true;
  private complete=false;
  private visible=true;
  private first=false;
  private terminal=false;
  private scanning=false;
  private alternative='scanner';
  private gearKey='';
  private lamp=false;
  constructor(private readonly scene:Scene,private readonly assets:AssetManager,rig:TransformNode,
    points:Record<EquipmentSlot,EquipmentSocket>){
    for(const [name,socket] of Object.entries(points) as [EquipmentSlot,EquipmentSocket][]){
      const node=new TransformNode(socket.name,scene);
      node.attachToBone(socket.bone,rig);node.position.set(...socket.position);
      if(socket.orientation)node.rotation.set(...socket.orientation);
      this.sockets.set(name,node);
    }
  }
  rebind(points:Record<EquipmentSlot,TransformNode>|null){
    this.sockets=points?new Map(Object.entries(points) as [EquipmentSlot,TransformNode][]):this.fallbackSockets;
    for(const [slot,entry] of this.slots){
      entry.anchor.parent=this.sockets.get(slot)!;
      if(slot==='BACK')entry.anchor.scaling.setAll(points ? .58 : 1);
    }
    this.placeHand();
  }
  private ensure(slot:EquipmentSlot,id:string){
    const existing=this.slots.get(slot);
    if(existing?.id===id&&existing.quality===this.quality)return;
    const entry=existing??{anchor:new TransformNode('equipment-'+slot,this.scene),device:null,id:'',
      quality:this.quality,revision:0};
    if(!existing){
      entry.anchor.parent=this.sockets.get(slot)!;
      if(slot==='BACK'&&this.sockets!==this.fallbackSockets)entry.anchor.scaling.setAll(.58);
      this.slots.set(slot,entry);
    }
    entry.id=id;entry.quality=this.quality;
    const ticket=++entry.revision;
    if(id==='none'){entry.device?.dispose();entry.device=null;return}
    void this.assets.instantiate(id,this.quality,entry.anchor,true).then(lease=>{
      if(entry.revision!==ticket||entry.anchor.isDisposed()){lease?.release();return}
      entry.device?.dispose();entry.device=lease?new DeviceVisual(lease):null;
      entry.anchor.setEnabled(this.slotVisible(slot));
      this.placeHand();this.complete=false;
    });
  }
  private slotVisible(slot:EquipmentSlot){
    if(this.first)return this.sockets!==this.fallbackSockets&&
      ((slot==='BELT'&&this.scanning)||(slot==='WRIST'&&this.terminal));
    return this.visible&&(slot!=='HEAD'||this.lamp)&&(slot!=='WRIST'||this.terminal||this.quality==='high');
  }
  private placeHand(){
    const belt=this.slots.get('BELT');
    if(!belt)return;
    belt.anchor.parent=this.sockets.get(this.scanning||this.alternative==='lamp'?'RIGHT_HAND':'BELT')!;
  }
  select(value:string){if(['scanner','lamp','none'].includes(value))this.alternative=value}
  update(scaling:number,scanning:boolean,first:boolean,illuminating:boolean,terminal:boolean){
    if(!this.available)return;
    this.quality=qualityName(scaling);this.scanning=scanning;this.visible=!first;this.lamp=illuminating;
    this.first=first;this.terminal=terminal;
    const key=[this.quality,+this.scanning,+first,+this.lamp,+terminal,this.alternative].join('/');
    if(key===this.gearKey&&this.complete)return;
    this.gearKey=key;this.complete=true;
    for(const [slot,id] of Object.entries(mounts) as [EquipmentSlot,string][]){
      this.ensure(slot,slot==='BELT'?(scanning?'scanner':this.alternative):id);
    }
    this.placeHand();
    for(const [slot,entry] of this.slots){
      entry.anchor.setEnabled(this.slotVisible(slot));
      entry.device?.update({...nominalDevice,powered:slot!=='HEAD'||this.lamp,active:slot==='BELT'&&scanning},
        this.quality!=='low');
    }
  }
  get hasBackpack(){return !!this.slots.get('BACK')?.device}
  diagnostics(){
    const hand=this.slots.get('BELT'), parent=hand?.anchor.parent;
    const socket=this.sockets.get('RIGHT_HAND');
    const locate=(node:TransformNode|undefined)=>{node?.computeWorldMatrix(true);return node?.absolutePosition??Vector3.Zero()};
    return {slots:[...this.slots].flatMap(([slot,m])=>m.device?[{slot,id:m.id}]:[]),
      scannerOnHand:this.scanning&&hand?.id==='scanner'&&!!hand.device&&parent===socket,
      handErrorM:parent===socket?Vector3.Distance(locate(hand?.anchor),locate(socket)):null,
      sockets:[...this.sockets.values()].map(n=>n.name)};
  }
  dispose(){
    this.available=false;
    for(const [slot,m] of this.slots){m.revision++;m.device?.dispose();m.anchor.dispose();this.slots.delete(slot)}
    for(const socket of this.fallbackSockets.values())socket.dispose();
  }
}
