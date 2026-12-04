import type { Vec3 } from './physics';

export function clearArmDistance(
  anchor:Vec3,back:Vec3,distance:number,ground:(x:number,z:number)=>number,
  blocked:(x:number,z:number,y:number)=>boolean=()=>false,
):number{
  const samples=Math.max(1,Math.ceil(distance/.60));
  for(let i=1;i<=samples;i++){
    const length=distance*i/samples;
    const x=anchor[0]+back[0]*length,y=anchor[1]+back[1]*length,z=anchor[2]+back[2]*length;
    if(y<ground(x,z)+.24||blocked(x,z,y))return Math.max(0,length-distance/samples);
  }
  return distance;
}
