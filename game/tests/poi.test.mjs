import assert from 'node:assert/strict';
import test from 'node:test';
import { generatePois, geodesic, PoiIndex } from '../src/expedition/poi.ts';
import { localFrame, ecefToLocal, localToEcef } from '../src/physics.ts';
const source={worldId:'candidate-A',sourceHash:'a'.repeat(64),seed:31};
const flat={radiusM:3500000,waterLevelM:null,height:site=>site.latitude*.2};

test('content is deterministic, source-scoped and reachable without changing terrain',()=>{
  const result=generatePois(source,flat);
  assert.deepEqual(generatePois(source,flat),result);
  assert.notDeepEqual(generatePois({...source,worldId:'candidate-B'},flat),result);
  const [base,mineral,ridge,relic]=result;
  for(const [p,lo,hi] of [[mineral,30,100],[ridge,150,400],[relic,400,900]]){
    const d=geodesic(base.site,p.site,flat.radiusM).distanceM;
    assert.ok(d>=lo&&d<=hi);
    assert.equal(p.access,'GROUND');
    assert.equal(p.elevationM,flat.height(p.site));
  }
  assert.equal(new Set(result.map(p=>p.id)).size,6);
  assert.ok(result.every(p=>Number.isFinite(p.elevationM)&&Number.isFinite(p.site.longitude)));
  assert.ok(result.every((p,i)=>result.slice(i+1).every(q=>
    geodesic(p.site,q.site,flat.radiusM).distanceM>24)));
});

test('deep water uses a floating relay route and impassable slopes have a bounded fallback',()=>{
  assert.ok(generatePois(source,{...flat,waterLevelM:90}).every(p=>p.access==='FLOATING_STATION'));
  const cliff=generatePois(source,{...flat,height:p=>(p.latitude+p.longitude)*1e9});
  assert.equal(cliff[0].access,'BASE_RELAY');
  assert.ok(cliff.slice(1).some(p=>p.access==='BASE_RELAY'));
});

test('geographic index resolves across the dateline independent of the floating origin',()=>{
  const [base]=generatePois(source,flat);
  const point={...base,site:{latitude:12,longitude:179.9999}};
  const index=new PoiIndex(flat.radiusM,[point]);
  assert.deepEqual(index.near({latitude:12,longitude:-179.9999},20),[point]);
  assert.equal(index.near({latitude:12,longitude:-178},200).length,0);
  const a=localFrame(12,179.999,flat.radiusM,0),b=localFrame(12,-179.999,flat.radiusM,0);
  const ecef=localToEcef(a,52,2,3);
  assert.ok(Math.hypot(...localToEcef(b,...ecefToLocal(b,ecef)).map((v,i)=>v-ecef[i]))<1e-8);
});
