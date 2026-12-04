import {moveOnSurface, type Site} from './player-motion.ts';
import {add, dot, geodeticUnit, length, localFrame, scale, sub, type Vec3} from './physics.ts';

export const FLIGHT_SPEEDS=[5,25,100,500,2000,10000,100000,1000000] as const;
export type FlightMode='Grounded'|'Hover'|'AtmosphericFlight'|'HighAltitude'|'SpaceFlight'|'OrbitAssist'|'Landing';
type FlightInput={east:number;north:number;up:number;boost:boolean;brake:boolean};
type FlightGround={radius:number;surface:(site:Site)=>number;ready:boolean;ceiling?:number};
export function synchronousReference(radius:number, gravity:number, omega:number, bound:number, eta:number|null){
  if(!omega)return {radius:null,speed:null,ratio:null,status:'无有限同步参考'};
  const mu=gravity*radius*radius,r=Math.cbrt(mu/omega**2);
  const ratio=eta===null?null:eta*(r/radius)**3;
  const status=r<=radius+bound?'参考位置低于安全高度':ratio===null?'缺少已验证潮汐参考':
    ratio>.01?'三恒星扰动超过筛查限值':'二体周期参考 · 受控观察';
  return {radius:r,speed:Math.sqrt(mu/r),ratio,status};
}

export function interpolateSystem(
 samples:readonly {t_s:number;positions_m:Record<string,Vec3>;velocities_mps?:Record<string,Vec3>}[],
 t:number, quantity:'positions_m'|'velocities_mps'='positions_m',
){
  let lo=0,hi=samples.length-1;
  if(hi<0||t<samples[lo]!.t_s||t>samples[hi]!.t_s)return null;
  while(hi-lo>1){const mid=(lo+hi)>>1;if(samples[mid]!.t_s<=t)lo=mid;else hi=mid}
  const a=samples[lo]!,b=samples[hi]!,f=hi===lo?0:(t-a.t_s)/(b.t_s-a.t_s);
  const left=a[quantity],right=b[quantity];
  if(!left||!right)return null;
  return Object.fromEntries(Object.entries(left).flatMap(([key,value])=>{
   const other=right[key];
   return other?[[key,add(value,scale(sub(other,value),f))]]:[];
  }));
}

export function fixedToInertial(p:Vec3,v:Vec3,basis:readonly Vec3[],origin:Vec3,velocity:Vec3,omega:number){
  const transform=(a:Vec3)=>add(add(scale(basis[0]!,a[0]),scale(basis[1]!,a[1])),scale(basis[2]!,a[2]));
  return {position:add(origin,transform(p)),
    velocity:add(velocity,transform(add(v,[-omega*p[1],omega*p[0],0])))};
}
export function inertialToFixed(p:Vec3,v:Vec3,basis:readonly Vec3[],origin:Vec3,velocity:Vec3,omega:number){
  const position=basis.map(axis=>dot(axis,sub(p,origin))) as Vec3;
  const relative=basis.map(axis=>dot(axis,sub(v,velocity))) as Vec3;
  return {position,velocity:sub(relative,[-omega*position[1],omega*position[0],0])};
}

/** Controlled local velocity in a planet-fixed frame. No changes to the scientific orbit. */
export class Flight {
  mode:FlightMode='Grounded';
  site:Site={latitude:0,longitude:0};
  height=0;
  speedIndex=1;
  velocity:Vec3=[0,0,0];
  orbitAltitude:number|null=null;
  private returnSite:Site|null=null;
  get active(){return this.mode!=='Grounded'}
  get speed(){return length(this.velocity)}
  get assisted(){return this.speedIndex>=6||this.orbitAltitude!==null}
  begin(site:Site,height:number){
    this.site=site;this.height=height;
    this.velocity=[0,0,0];this.mode='Hover';this.orbitAltitude=null;this.returnSite=null;
  }
  end(){this.mode='Grounded';this.velocity=[0,0,0];this.orbitAltitude=null}
  land(returnSite:Site|null=null){
    if(this.active){
      this.orbitAltitude=null;this.mode='Landing';this.velocity=[0,0,0];this.returnSite=returnSite;
    }
  }
  orbit(height:number){if(this.active){this.orbitAltitude=height;this.velocity=[0,0,0]}}
  step(input:FlightInput,dt:number,ground:FlightGround,atmosphere:number,relief:number,sea=0){
    if(!this.active||dt<=0)return;
    const local=()=>ground.surface(this.site);
    const clearance=this.height-local();
    const global=clearance>Math.max(relief*2+Math.max(0,sea),ground.radius*.008);
    const preset=FLIGHT_SPEEDS[this.speedIndex]??25;
    const speed=Math.min(preset*(input.boost?2:1),Math.max(10,clearance*1.4),
      global?1000000:10000);
    const landing=this.mode==='Landing';
    if(!landing&&input.up!==0)this.orbitAltitude=null;
    const targetAltitude=this.orbitAltitude;
    let cruise:Vec3|null=null;
    if(landing&&this.returnSite){
      const frame=localFrame(this.site.latitude,this.site.longitude,ground.radius,0);
      const aim=geodeticUnit(this.returnSite.latitude,this.returnSite.longitude);
      const distance=ground.radius*Math.atan2(length(sub(aim,scale(frame.up,dot(aim,frame.up)))),
        dot(aim,frame.up));
      if(distance>1){
        const clearanceNeeded=Math.max(relief*2.5,ground.radius*.016);
        const targetSpeed=Math.min(1000000,distance*.8);
        const bearing=Math.atan2(dot(aim,frame.east),dot(aim,frame.north));
        cruise=clearance<clearanceNeeded*.98
          ?[0,0,Math.min(300000,Math.max(20,(clearanceNeeded-clearance)*.8))]
          :[Math.sin(bearing)*targetSpeed,Math.cos(bearing)*targetSpeed,0];
      }
    }
    const target:Vec3=input.brake?[0,0,0]:landing
      ?cruise??[0,0,-Math.min(global?1000000:10000,Math.max(2,clearance*.60))]
      :targetAltitude!==null?[input.east*speed,input.north*speed,Math.max(-1000000,Math.min(1000000,(targetAltitude-this.height)*.75))]
        :[input.east*speed,input.north*speed,input.up*speed];
    if(length(target)>speed&&!landing&&targetAltitude===null)
      target.forEach((value,i,values)=>{values[i]=value/Math.hypot(input.east,input.north,input.up)});
    const blend=-Math.expm1(-dt*(input.brake?14:4));
    this.velocity=add(this.velocity,scale(sub(target,this.velocity),blend));
    if(landing&&clearance<Math.max(2,this.speed*dt+1)&&!ground.ready){
      this.velocity=[0,0,0];return;
    }
    const stride=Math.hypot(this.velocity[0],this.velocity[1])*dt;
    const count=global?1:Math.max(1,Math.ceil(stride/Math.max(.24,clearance*.24)));
    const h=dt/count;
    for(let i=0;i<count;i++){
      const next=moveOnSurface(this.site,this.velocity[0]*h,this.velocity[1]*h,
        ground.radius+Math.max(0,this.height));
      const floor=ground.surface(next);
      const nextHeight=this.height+this.velocity[2]*h;
      if(nextHeight<=floor+.05){
        if(landing&&ground.ready){this.height=floor;this.end();return}
        this.velocity=[0,0,Math.max(0,this.velocity[2])];
        this.height=Math.max(this.height,local()+.05);
        break;
      }
      const ceiling=ground.ceiling??ground.radius*40;
      this.site=next;this.height=Math.min(ceiling,nextHeight);
      if(nextHeight>=ceiling)this.velocity[2]=Math.min(0,this.velocity[2]);
    }
    if(landing)return;
    const above=this.height-local();
    const previous=this.mode;
    if(targetAltitude!==null&&Math.abs(this.height-targetAltitude)<Math.max(5,targetAltitude*.00005)){
      this.mode='OrbitAssist';return;
    }
    const spaceEdge=Math.max(atmosphere,ground.radius*.012);
    this.mode=above>spaceEdge*(previous==='SpaceFlight'?.87:1)?'SpaceFlight':
      above>Math.max(ground.radius*.0008,atmosphere*.25)*(previous==='HighAltitude'?.85:1)
        ?'HighAltitude':atmosphere>0&&above>(previous==='AtmosphericFlight'?16:24)?'AtmosphericFlight':'Hover';
  }
}
