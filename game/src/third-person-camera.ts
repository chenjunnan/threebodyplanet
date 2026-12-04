import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import { clearArmDistance } from './camera-arm';
import { PLAYER_EYE_M } from './player-motion';
import type { Vec3 } from './physics';

export class ThirdPersonCamera {
  distance=6.3;
  private arm=6.3;
  private anchor=Vector3.Zero();
  private initialized=false;
  constructor(private readonly camera:FreeCamera){}
  zoom(delta:number){
    this.distance=Math.max(2.2,Math.min(13,this.distance*Math.exp(delta*.0011)));
  }
  reset(){this.initialized=false;this.arm=this.distance}
  update(dt:number,feet:Vector3,first:boolean,ground:(x:number,z:number)=>number,
    blocked:(x:number,z:number,y:number)=>boolean){
    const want=new Vector3(feet.x,feet.y+PLAYER_EYE_M,feet.z);
    if(!this.initialized||first){this.anchor.copyFrom(want);this.initialized=true}
    else Vector3.LerpToRef(this.anchor,want,-Math.expm1(-dt*14),this.anchor);
    this.anchor.y=Math.max(this.anchor.y,ground(this.anchor.x,this.anchor.z)+.26);
    if(first){this.camera.position.copyFrom(this.anchor);return}
    const yaw=this.camera.rotation.y,pitch=this.camera.rotation.x;
    const cos=Math.cos(pitch);
    const back:Vec3=[-Math.sin(yaw)*cos,Math.sin(pitch),-Math.cos(yaw)*cos];
    const center:Vec3=[this.anchor.x,this.anchor.y,this.anchor.z];
    const safe=clearArmDistance(center,back,this.distance,ground,blocked);
    this.arm=Math.min(safe,this.arm+(this.distance-this.arm)*-Math.expm1(-dt*9));
    this.camera.position.set(
      center[0]+back[0]*this.arm,center[1]+back[1]*this.arm,center[2]+back[2]*this.arm,
    );
  }
  get resolvedDistance(){return this.arm}
}
