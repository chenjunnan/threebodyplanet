import type { MotionState } from './player-motion';

export type SuitPose = [number,number,number,number,number,number,number,number,number];
export const REST_POSE:SuitPose=[0,0,0,0,0,0,0,0,0];

export function poseTarget(state:MotionState,phase:number):SuitPose{
  const swing=Math.sin(phase), back=Math.cos(phase);
  switch(state){
    case 'Walk': return [swing*.47,-swing*.47,.19+Math.max(0,back)*.30,
      .19+Math.max(0,-back)*.30,-swing*.36,swing*.36,-.17,-.17,.035];
    case 'Run': return [swing*.79,-swing*.79,.35+Math.max(0,back)*.61,
      .35+Math.max(0,-back)*.61,-swing*.64,swing*.64,-.48,-.48,.17];
    case 'Jump': return [-.40,.23,.58,.33,-.52,-.62,-.37,-.37,-.13];
    case 'Fall': return [ .12,-.23,.29,.56,.33,.20,-.32,-.32,-.04];
    case 'Land': return [-.24,-.24,.68,.68,.30,.30,-.35,-.35,.22];
    case 'Turn': return [swing*.19,-swing*.19,.15,.15,-swing*.17,swing*.17,-.1,-.1,.04];
    case 'Idle': return [0,0,.04,.04,.065*swing,.065*swing,-.08,-.08,.025*swing];
  }
}

export function blendPose(previous:SuitPose,target:SuitPose,dt:number):SuitPose{
  const fraction=-Math.expm1(-dt*13);
  return previous.map((value,i)=>value+(target[i]!-value)*fraction) as SuitPose;
}
