import assert from 'node:assert/strict';
import test from 'node:test';
import {Flight,fixedToInertial,inertialToFixed,interpolateSystem,synchronousReference}
  from '../src/flight.ts';

test('tracked flight rises, enters space and holds when landing terrain is unavailable',()=>{
  const flight=new Flight(),site={latitude:0,longitude:0};
  const terrain={radius:6e6,surface:()=>350,ready:true};
  const controls={east:0,north:0,up:1,boost:false,brake:false};
  flight.begin(site,350.25);flight.speedIndex=7;
  for(let i=0;i<400;i++)flight.step(controls,.05,terrain,0,500);
  assert.equal(flight.mode,'SpaceFlight');
  assert.ok(flight.height>1e5);
  flight.land();
  for(let i=0;i<950;i++)flight.step(controls,.05,{...terrain,ready:false},0,500);
  assert.equal(flight.mode,'Landing');
  assert.ok(flight.height>350);
  for(let i=0;i<100;i++)flight.step(controls,.05,terrain,0,500);
  assert.equal(flight.mode,'Grounded');
  assert.equal(flight.height,350);
});

test('reference orbit rejects unsupported and strongly perturbed conditions',()=>{
  assert.equal(synchronousReference(6371000,9.81,0,20000,0).radius,null);
  const orbit=synchronousReference(6371000,9.81,2*Math.PI/86164,100000,0);
  assert.ok(orbit.radius>4.2e7&&orbit.radius<4.3e7);
  assert.ok(synchronousReference(6371000,9.81,2*Math.PI/86164,100000,.01).ratio>1);
});

test('frame conversion includes spin and timeline stays within committed bounds',()=>{
  const basis=[[0,1,0],[-1,0,0],[0,0,1]];
  const fixed=[20,30,40],drift=[1,2,3],origin=[1e9,1e9,1e9],velocity=[24,25,30];
  const inertial=fixedToInertial(fixed,drift,basis,origin,velocity,.2);
  assert.notDeepEqual(inertial.velocity,velocity);
  assert.deepEqual(inertialToFixed(inertial.position,inertial.velocity,basis,origin,velocity,.2),
    {position:fixed,velocity:drift});
  const track=[{t_s:4,positions_m:{'planet-1':[1,2,3]}},
    {t_s:8,positions_m:{'planet-1':[3,6,9]}}];
  assert.deepEqual(interpolateSystem(track,6),{'planet-1':[2,4,6]});
  assert.equal(interpolateSystem(track,9),null);
});

test('planet framing retains a margin in both viewport orientations',async()=>{
  const {angularDiameter,wholePlanetAltitude}=await import('../src/observation.ts');
  const radius=6371000,bound=15000,fov=1.05;
  for(const aspect of [16/9,9/16]){
    const distance=radius+wholePlanetAltitude(radius,bound,fov,aspect);
    const shortFov=2*Math.atan(Math.min(1,aspect)*Math.tan(fov/2));
    assert.ok(Math.abs(angularDiameter(radius+bound,distance)/shortFov-.86)<1e-12);
  }
});

test('planet-fixed navigation axes and stellar occlusion handle thin horizons',async()=>{
  const {basisProject,inertialToFixedBasis,planetOccludes}=await import('../src/observation.ts');
  const axes=inertialToFixedBasis([0,0,3],Math.PI/2);
  const expected=[1,0,0];
  basisProject(axes,[0,1,0]).forEach((value,i)=>assert.ok(Math.abs(value-expected[i])<1e-12));
  assert.ok(planetOccludes([2,0,0],[-1,0,0],1,4));
  assert.ok(!planetOccludes([2,0,0],[1,0,0],1,4));
  assert.ok(!planetOccludes([2,0,0],[-1,0,0],1,.9));
  assert.ok(!planetOccludes([2,0,0],[0,1,0],1,4));
});

test('regional terrain leaves are disjoint as visible horizon expands',async()=>{
  const {cubeTileAt,playerTileCover,regionalDepth,tileKey,tileNormal}=await import('../src/physics.ts');
  const radius=6e6,level=12,tileWidth=2*radius/2**level;
  assert.equal(regionalDepth(0,radius,tileWidth),3);
  assert.ok(regionalDepth(10000,radius,tileWidth)>regionalDepth(100,radius,tileWidth));
  for(const dir of [[1,0,0],[1,1,1],[0,0,1]]){
    const tiles=playerTileCover(dir,level,7),leaves=new Set(tiles.map(tileKey));
    assert.equal(leaves.size,tiles.length);
    assert.ok(tiles.some(tile=>tile.level===level-7));
    for(const tile of tiles)for(let parent=level-7;parent<tile.level;parent++){
      assert.ok(!leaves.has(tileKey(cubeTileAt(tileNormal(tile,.5,.5),parent))));
    }
  }
});
