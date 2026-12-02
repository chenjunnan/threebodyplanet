import test from 'node:test';
import assert from 'node:assert/strict';
import { dressing, detailBlocks, routeClear } from '../src/art/detail-positions.ts';
import { geodesic } from '../src/expedition/poi.ts';
const zero={latitude:0,longitude:0};
const config={world:'fixture-a',seed:72,radiusM:6.37e6,center:zero,quality:'medium',ice:false,
  protectedRoute:[zero,{latitude:.003,longitude:.003}],elevation:()=>12,waterLevelM:null};

test('dressing stays deterministic and leaves P2.3 routes and spawn clear',()=>{
  const a=dressing(config);
  assert.ok(a.length>12&&a.length<=50);
  assert.deepEqual(a,dressing(config));
  assert.notDeepEqual(a,dressing({...config,world:'fixture-b'}));
  assert.ok(a.every(p=>routeClear(p.site,config.protectedRoute,config.radiusM,1.5)));
  assert.ok(a.filter(p=>p.collisionM).every(p=>routeClear(p.site,config.protectedRoute,config.radiusM,44+p.scale)));
  assert.ok(a.every(p=>geodesic(zero,p.site,config.radiusM).distanceM<=56.01));
});

test('water excludes dry dressing, ice has distinct assets and collisions are bounded',()=>{
  assert.deepEqual(dressing({...config,waterLevelM:13}),[]);
  assert.ok(dressing({...config,ice:true}).some(p=>p.asset.startsWith('ice-')));
  assert.ok(dressing({...config,quality:'low'}).length<=18);
  assert.ok(dressing({...config,protectedRoute:[],quality:'high'}).some(point=>point.collisionM>0));
  assert.equal(detailBlocks([.4,0,.4],[0,0,0],.6),true);
  assert.equal(detailBlocks([.4,0,.4],[0,0,0],.5),false);
});
