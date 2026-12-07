import assert from 'node:assert/strict';
import test from 'node:test';
import {PlayerMotion,moveOnSurface} from '../src/player-motion.ts';
import {blendPose,poseTarget} from '../src/player-pose.ts';
import {rockSurfaceHeight} from '../src/art/rock-surface.ts';
import {clearArmDistance} from '../src/camera-arm.ts';

const idle={forward:0,strafe:0,yaw:0,run:false,jump:false,travel:1};
const world={radiusM:6.371e6,gravityMps2:9.81,support:()=>0,blocked:()=>false};
const advance=(player,input,environment=world,steps=60)=>{
  for(let i=0;i<steps;i++)player.step(input,1/60,environment);
};

test('locomotion starts, accelerates, runs, brakes and turns using frame time',()=>{
  const player=new PlayerMotion();
  advance(player,{...idle,forward:1});
  assert.equal(player.state,'Walk');
  assert.ok(player.site.latitude>0);
  assert.ok(player.speed>2.4&&player.speed<2.51);
  advance(player,{...idle,forward:1,run:true});
  assert.equal(player.state,'Run');assert.ok(player.speed>5.5);
  const heading=player.heading;
  advance(player,{...idle,yaw:Math.PI/2},world,1);
  assert.equal(player.heading,heading);
  advance(player,idle);
  assert.equal(player.state,'Idle');
  advance(player,{...idle,yaw:Math.PI/2});
  assert.equal(player.state,'Idle');
  assert.equal(player.heading,heading);
  advance(player,{...idle,yaw:Math.PI/2,forward:1});
  assert.ok(Math.abs(player.heading-Math.PI/2)<.002);
});

test('jump, fall and land remain playable at different archived gravities',()=>{
  const flight=gravityMps2=>{
    const player=new PlayerMotion(),environment={...world,gravityMps2};
    player.step({...idle,jump:true},1/60,environment);
    const states=[player.state];
    let steps=0, peak=player.feetM;
    do {
      advance(player,idle,environment,1);states.push(player.state);
      peak=Math.max(peak,player.feetM);
    }while(!player.isGrounded&&++steps<1800);
    assert.equal(player.feetM,0);
    assert.equal(states[0],'Jump');assert.ok(states.includes('Fall'));assert.equal(states.at(-1),'Land');
    advance(player,idle,environment);
    assert.equal(player.state,'Idle');
    return peak;
  };
  assert.ok(flight(1.6)>flight(9.81));
  assert.ok(flight(9.81)>flight(24));
});

test('terrain steps are accepted, cliffs and static blockers stop the capsule',()=>{
  const player=new PlayerMotion();
  const input={...idle,forward:1};
  advance(player,input,{...world,support:s=>s.latitude>0?2:0});
  assert.equal(player.site.latitude,0);
  advance(player,input,{...world,support:s=>s.latitude*Math.PI/180*world.radiusM*2});
  assert.equal(player.site.latitude,0);
  advance(player,input,{...world,blocked:()=>true});
  assert.equal(player.site.latitude,0);
  advance(player,input,{...world,support:s=>s.latitude>0?.23:0});
  assert.ok(player.site.latitude>0);
  assert.equal(player.feetM,0);
  assert.ok(moveOnSurface({latitude:0,longitude:179.99999},10,0,world.radiusM).longitude<0);
});

test('blend poses stay continuous at animation transitions',()=>{
  const idlePose=poseTarget('Idle',0);
  const running=poseTarget('Run',1.3);
  const next=blendPose(idlePose,running,1/60);
  assert.notDeepEqual(next,idlePose);
  assert.notDeepEqual(next,running);
  for(let i=0;i<next.length;i++)
    assert.ok(Math.abs(next[i]-idlePose[i])<Math.abs(running[i]-idlePose[i]));
  for(const name of ['Idle','Walk','Run','Jump','Fall','Land','Turn'])
    assert.equal(poseTarget(name,.5).length,9);
});

test('third-person spring arm contracts before terrain and solid obstacles',()=>{
  const anchor=[0,1.65,0],back=[0,0,-1];
  assert.equal(clearArmDistance(anchor,back,6,()=>0),6);
  assert.ok(clearArmDistance(anchor,back,6,(_x,z)=>z<-2?2:0)<=2);
  const blocked=clearArmDistance(anchor,back,6,()=>0,(_x,z)=>Math.abs(z+2.4)<.41);
  assert.ok(blocked<2.4&&blocked>0);
});


test('solid rock blocks walking and supports jumping and standing on a sloped top',()=>{
  const triangles=Float32Array.from([-1,.71,1, 1,.79,1, -1,.79,3, 1,.79,1, 1,.87,3, -1,.79,3]);
  const z=site=>site.latitude*Math.PI/180*world.radiusM;
  const environment={...world,gravityMps2:24,
    support:site=>Math.max(0,rockSurfaceHeight(triangles,0,z(site))),
    blocked:(site,radius,height)=>rockSurfaceHeight(triangles,0,z(site),radius)>height+.025,
  };
  const player=new PlayerMotion(),forward={...idle,forward:1};
  advance(player,forward,environment);
  assert.ok(z(player.site)<.7);
  advance(player,{...forward,jump:true},environment,1);
  advance(player,forward,environment,33);
  assert.ok(Math.abs(environment.support(player.site)-(.75+.04*(z(player.site)-1)))<1e-6);
  assert.equal(player.state,'Land');
  assert.equal(player.feetM,0);
  advance(player,idle,environment);
  assert.equal(player.state,'Idle');
  assert.ok(environment.support(player.site)>.75);
  assert.equal(player.feetM,0);
  advance(player,forward,environment,65);
  assert.ok(z(player.site)>3);
  assert.equal(player.feetM,0);
});

test('rock footprint follows the mesh silhouette and the slope of its top',()=>{
  const triangles=Float32Array.from([0,0,0, 2,2,0, 0,0,2]);
  assert.equal(rockSurfaceHeight(triangles,1,0),1);
  assert.equal(rockSurfaceHeight(triangles,1,0,.25),1.25);
  assert.equal(rockSurfaceHeight(triangles,1.1,1.1),-Infinity);
});
