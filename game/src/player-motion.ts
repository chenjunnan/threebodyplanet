export type MotionState='Idle'|'Walk'|'Run'|'Jump'|'Fall'|'Land'|'Turn';
export interface Site {latitude:number;longitude:number}
export interface MoveInput {forward:number;strafe:number;yaw:number;run:boolean;jump:boolean;travel:number}
export interface MovementEnvironment {
  radiusM:number;
  gravityMps2:number;
  support(site:Site):number;
  blocked(site:Site,radiusM:number,feetHeight:number):boolean;
}

export const PLAYER_RADIUS_M=.32;
export const PLAYER_EYE_M=1.64;
const STEP_UP=.34;
const MAX_SLOPE=Math.tan(50*Math.PI/180);
const radians=Math.PI/180;

export function moveOnSurface(site:Site,eastM:number,northM:number,radiusM:number):Site{
  const distance=Math.hypot(eastM,northM);
  if(distance===0)return site;
  const latitude=site.latitude*radians,arc=distance/radiusM;
  const bearing=Math.atan2(eastM,northM);
  const next=Math.asin(Math.max(-1,Math.min(1,Math.sin(latitude)*Math.cos(arc)
    +Math.cos(latitude)*Math.sin(arc)*Math.cos(bearing))));
  const longitude=site.longitude*radians+Math.atan2(
    Math.sin(bearing)*Math.sin(arc)*Math.cos(latitude),
    Math.cos(arc)-Math.sin(latitude)*Math.sin(next),
  );
  return {latitude:Math.max(-89.9,Math.min(89.9,next/radians)),
    longitude:((longitude/radians+540)%360+360)%360-180};
}

function angleChange(from:number,to:number){
  return Math.atan2(Math.sin(to-from),Math.cos(to-from));
}

export class PlayerMotion {
  site:Site={latitude:0,longitude:0};
  feetM=0;
  verticalMps=0;
  heading=0;
  speed=0;
  state:MotionState='Idle';
  gravityMps2=9.81;
  private eastMps=0;
  private northMps=0;
  private landing=0;
  private grounded=true;

  reset(site:Site,feetM=0){
    this.site=site;this.feetM=Math.max(0,Math.min(80,feetM));
    this.grounded=this.feetM===0;this.verticalMps=0;this.landing=0;
    this.eastMps=0;this.northMps=0;this.speed=0;
    this.state=this.grounded?'Idle':'Fall';
  }

  step(input:MoveInput,dt:number,environment:MovementEnvironment){
    this.gravityMps2=Math.max(.7,Math.min(28,environment.gravityMps2));
    const grip=-Math.expm1(-dt*(this.grounded?12:3.2));
    const magnitude=Math.max(1,Math.hypot(input.forward,input.strafe));
    const speed=(input.run?5.6:2.5)*input.travel/magnitude;
    const east=(Math.sin(input.yaw)*input.forward+Math.cos(input.yaw)*input.strafe)*speed;
    const north=(Math.cos(input.yaw)*input.forward-Math.sin(input.yaw)*input.strafe)*speed;
    this.eastMps+=(east-this.eastMps)*grip;
    this.northMps+=(north-this.northMps)*grip;
    if(Math.hypot(east,north)<.001&&Math.hypot(this.eastMps,this.northMps)<.035){
      this.eastMps=0;this.northMps=0;
    }
    if(input.jump&&this.grounded){
      this.verticalMps=Math.max(4.6,Math.sqrt(2*this.gravityMps2*1.05));
      this.grounded=false;this.landing=0;
    }
    this.landing=Math.max(0,this.landing-dt);
    const distance=Math.hypot(this.eastMps,this.northMps)*dt;
    // Walking checks the capsule at sub-step spacing. High-speed survey mode
    // uses a bounded sampling budget and retains the same endpoint collision.
    const steps=Math.min(16,Math.max(1,Math.ceil(dt*60),Math.ceil(distance/.24)));
    const h=dt/steps;
    let ground=environment.support(this.site), actual=0;
    let height=ground+this.feetM;
    for(let i=0;i<steps;i++){
      if(distance>0){
        const candidate=moveOnSurface(this.site,this.eastMps*h,this.northMps*h,environment.radiusM);
        const floor=environment.support(candidate), gain=floor-ground;
        const stride=distance/steps;
        const isSlope=gain<=MAX_SLOPE*stride+.001;
        const isStep=()=>{
          if(gain>STEP_UP)return false;
          const ahead=moveOnSurface(candidate,this.eastMps*h*.24/stride,
            this.northMps*h*.24/stride,environment.radiusM);
          return Math.abs(environment.support(ahead)-floor)<.11;
        };
        const nextHeight=this.grounded?Math.max(height,floor)+STEP_UP:
          Math.max(height,height+this.verticalMps*h-.5*this.gravityMps2*h*h);
        if((this.grounded?isSlope||isStep():floor<=nextHeight+.025)
          &&!environment.blocked(candidate,PLAYER_RADIUS_M,nextHeight)){
          if(this.grounded&&gain>=-Math.max(.45,MAX_SLOPE*stride)){
            height=floor;
          }else if(this.grounded){
            this.grounded=false;
          }
          this.site=candidate;ground=floor;actual+=stride;
        }
      }
      if(!this.grounded){
        height+=this.verticalMps*h-.5*this.gravityMps2*h*h;
        this.verticalMps-=this.gravityMps2*h;
        if(height<=ground&&this.verticalMps<=0){
          height=ground;this.verticalMps=0;this.grounded=true;this.landing=.20;
        }
      }
    }
    this.feetM=Math.max(0,height-ground);
    this.speed=dt>0?actual/dt:0;
    let turn=0;
    if(east!==0||north!==0){
      const looking=this.speed>.1?Math.atan2(this.eastMps,this.northMps):Math.atan2(east,north);
      turn=angleChange(this.heading,looking);
      this.heading+=turn*-Math.expm1(-dt*11);
    }
    this.state=!this.grounded?(this.verticalMps>0?'Jump':'Fall'):this.landing>0?'Land':
      this.speed>.1?(input.run?'Run':'Walk'):Math.abs(turn)>.27?'Turn':'Idle';
  }

  stopHorizontal(){this.eastMps=0;this.northMps=0;this.speed=0}

  get isGrounded(){return this.grounded}
}
