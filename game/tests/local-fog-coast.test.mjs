import assert from 'node:assert/strict';
import test from 'node:test';
import {NO_SURFACE_FOG,surfaceFog} from '../src/surface-fog.ts';
import {coastPolygon,SHORE_DEPTH_M,shoreFaceWeight,shoreSlopeWeight} from '../src/coast-contact.ts';

function environment(values={},events=['FOG']){
  const fields=Object.fromEntries(Object.entries({
    surface_pressure:103178,air_density:1.23,relative_humidity:.998,specific_humidity:.017,
    dew_point:289.46,air_temperature:289.49,eastward_wind:.02,northward_wind:-.04,...values,
  }).map(([name,value])=>[name,{value,quality:'PARAMETERIZED'}]));
  return {fields,weather:{active_events:events,quality:'PARAMETERIZED'}};
}

test('ground fog remains thin and local when v1 only supports a fog diagnostic',()=>{
  const dense=surfaceFog(environment());
  assert.ok(dense.opacity>.15&&dense.opacity<=.22);
  assert.ok(dense.rangeM<400&&dense.heightM<40);
  const weak=surfaceFog(environment({relative_humidity:.965,dew_point:288.7,specific_humidity:.0015}));
  assert.ok(weak.opacity>0&&weak.opacity<dense.opacity);
  assert.ok(weak.rangeM<dense.rangeM);
});

test('clear, dry, uncertain, sparse, windy and airless columns do not add ground fog',()=>{
  const uncertain=environment();
  uncertain.fields.eastward_wind.quality='UNCERTAIN';
  for(const input of [environment({},[]),environment({relative_humidity:.6}),
    environment({air_density:.015}),environment({specific_humidity:.000001}),
    environment({eastward_wind:12}),environment({surface_pressure:0}),uncertain]){
    assert.deepEqual(surfaceFog(input),NO_SURFACE_FOG);
  }
});

test('beach transition fades out with slope and is absent on steep and vertical shores',()=>{
  assert.equal(shoreSlopeWeight(.05),1);
  assert.ok(shoreSlopeWeight(.27)>0&&shoreSlopeWeight(.27)<1);
  assert.equal(shoreSlopeWeight(.36),0);
  assert.equal(shoreSlopeWeight(4),0);
  assert.equal(shoreSlopeWeight(Infinity),0);
  assert.equal(shoreFaceWeight([0,0,0],[10,1,0],[0,0,10],[0,1,0]),1);
  assert.equal(shoreFaceWeight([0,0,0],[1,8,0],[0,0,10],[0,1,0]),0);
  assert.equal(shoreFaceWeight([0,0,0],[0,8,0],[0,0,10],[0,1,0]),0);
});

test('clipping a water edge interpolates the shore effect without inventing it on a cliff',()=>{
  const points=[
    {xyz:[0,0,0],depth:-1,shore:0},
    {xyz:[2,0,0],depth:1,shore:1},
    {xyz:[0,0,5],depth:5,shore:.5},
  ];
  const wet=coastPolygon(points);
  assert.ok(wet.some(p=>p.depth===0&&p.shore===.5));
  const shallows=coastPolygon(wet,SHORE_DEPTH_M,false);
  const ocean=coastPolygon(wet,SHORE_DEPTH_M);
  assert.deepEqual(
    shallows.filter(p=>p.depth===SHORE_DEPTH_M).sort((a,b)=>a.xyz[2]-b.xyz[2]),
    ocean.filter(p=>p.depth===SHORE_DEPTH_M).sort((a,b)=>a.xyz[2]-b.xyz[2]),
  );
  assert.ok(coastPolygon(points.map(p=>({...p,shore:0}))).every(p=>p.shore===0));
});
