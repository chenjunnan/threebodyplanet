import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dot,
  ecefToLocal,
  floatingOriginRequired,
  geodeticUnit,
  localFrame,
  localToEcef,
  planetSurfaceBasis,
  stellarAngularRadius,
  stitchTerrainEdge,
  tileNormal,
  terrainHeight,
  terrainGridHeight,
  wrapLongitudeDeg,
} from '../src/physics.ts';

test('double precision local frame round trip stays below one micrometre', () => {
  const frame = localFrame(22.4, -93.75, 6_371_000, 1423.5);
  const local = [9_876.25, 123.75, -8_765.5];
  const recovered = ecefToLocal(
    frame,
    localToEcef(frame, local[0], local[1], local[2]),
  );
  assert.ok(Math.hypot(
    recovered[0] - local[0],
    recovered[1] - local[1],
    recovered[2] - local[2],
  ) < 1e-6);
});

test('stellar angular radius uses exact asin geometry', () => {
  const radius = 696_340_000;
  const distance = 149_597_870_700;
  assert.ok(
    Math.abs(stellarAngularRadius(radius, distance) - Math.asin(radius / distance))
      < 1e-15,
  );
  assert.throws(() => stellarAngularRadius(radius, radius - 1));
});

test('rotating planet surface basis remains orthonormal', () => {
  const basis = planetSurfaceBasis([0.2, -0.3, 0.932737905], -12, 116, 123.4);
  assert.ok(Math.abs(dot(basis.up, basis.east)) < 1e-12);
  assert.ok(Math.abs(dot(basis.up, basis.north)) < 1e-12);
  assert.ok(Math.abs(dot(basis.east, basis.north)) < 1e-12);
});

test('terrain boundary sampling is deterministic and continuous', () => {
  const modes = [{
    direction: [1, 0, 0],
    phase: 0.3,
    frequency: 4,
    amplitude: 1,
  }];
  const model = {
    continent_scale: 0.5,
    mountain_strength: 0,
    fault_strength: 0,
    canyon_strength: 0,
    plain_fraction: 0,
    ridge_directions: [],
    fault_normals: [],
  };
  const boundary = geodeticUnit(10, 20);
  const a = terrainHeight(boundary, modes, model, 10_000, 0.8);
  const b = terrainHeight(boundary, modes, model, 10_000, 0.8);
  assert.equal(a, b);
});

test('current environment morphology v2 produces finite relief', () => {
  const model = {
    model: 'environment_morphology_proxy_v2',
    base_scale: 0.56,
    rugged_modes: [{
      amplitude_fraction: 0.02,
      direction: [0, 1, 0],
      frequency: 17,
      phase: 0.4,
    }],
    plains: [],
    ridges: [],
    faults: [],
  };
  const height = terrainHeight(
    geodeticUnit(0, 0),
    [{ direction: [1, 0, 0], phase: 0.3, frequency: 2.4, amplitude: 0.38 }],
    model,
    18_000,
    0.72,
  );
  assert.ok(Number.isFinite(height));
  assert.ok(Math.abs(height) <= 18_000);
});

test('unknown terrain contracts fail instead of silently creating NaN vertices', () => {
  assert.throws(() => terrainHeight(
    geodeticUnit(0, 0), [], {}, 18_000, 0.72,
  ), /unsupported terrain model/);
});

test('floating origin has a deterministic SI-metre threshold', () => {
  assert.equal(floatingOriginRequired(900, 1200), false);
  assert.equal(floatingOriginRequired(901, 1200), true);
});

test('crossing the antimeridian uses a nearby terrain offset in both directions', () => {
  const radius = 6_371_000;
  const eastM = wrapLongitudeDeg(-179.999 - 179.999) * Math.PI / 180 * radius;
  const westM = wrapLongitudeDeg(179.999 - (-179.999)) * Math.PI / 180 * radius;
  assert.ok(eastM > 222 && eastM < 223);
  assert.ok(Math.abs(eastM + westM) < 1e-6);
  assert.equal(floatingOriginRequired(eastM, 0), false);
  assert.equal(wrapLongitudeDeg(-1261), 179);
});

test('cube tiles retain shared edges across face and tessellation boundaries', async () => {
  const {tileSurfacePoint, tileCover, playerTileCover, cubeTileAt, tileKey, tileResolution} =
    await import('../src/physics.ts');
  const a = {face:0,level:4,column:0,row:6};
  const b = {face:4,level:4,column:15,row:6};
  const point = n => n.map(value => value * (6.4e6 + 1700 * Math.sin(n[1] * 24)));
  for(let i=0;i<=32;i++){
    const fine = tileSurfacePoint(a,0,i,32,point);
    const coarseStart = tileSurfacePoint(b,8,Math.floor(i/4),8,point);
    const coarseEnd = tileSurfacePoint(b,8,Math.min(8,Math.ceil(i/4)),8,point);
    const t = (i%4)/4;
    const expected = coarseStart.map((p,k) => p+(coarseEnd[k]-p)*t);
    assert.ok(Math.hypot(...fine.map((x,k)=>x-expected[k]))<1e-8);
  }
  const tiles = tileCover([1,0,0],12);
  assert.equal(tiles.length,new Set(tiles.map(tileKey)).size);
  assert.ok(tiles.some(tile=>tile.level<12));
  for(const direction of [[1,0,0],[-1,1,1],[1,-1,1],geodeticUnit(45,90)]){
    const refined=playerTileCover(direction,12).map(tileKey);
    assert.equal(refined.length,new Set(refined).size);
    assert.ok(refined.length<=220);
    assert.ok(!refined.includes(tileKey(cubeTileAt(direction,12))));
    assert.ok(refined.includes(tileKey(cubeTileAt(direction,16))));
  }
  const boundary=playerTileCover([1,0,0],12);
  assert.ok(boundary.some(t=>t.level===16&&t.column<2**15));
  assert.ok(boundary.some(t=>t.level===16&&t.column>=2**15));
  assert.ok(tileResolution(100,3000)>tileResolution(14000,3000));
  assert.equal(tileResolution(100,3000),32);
});


test('fine terrain edges land on the shared coarse chord', () => {
  const coarse={face:0,level:2,column:0,row:1};
  const fine={face:0,level:4,column:4,row:5};
  const sample=([x,y,z])=>[x*(10+z*z),y*(10+z*z),z*(10+z*z)];
  const finePoint=tileNormal(fine,0,.25);
  const actual=stitchTerrainEdge(finePoint,coarse,sample);
  const a=sample(tileNormal(coarse,1,.25)),b=sample(tileNormal(coarse,1,.375));
  assert.ok(Math.hypot(...actual.map((value,i)=>value-(a[i]+b[i])/2))<1e-12);
});


test('terrain contacts intersect the triangle plane rather than the analytical sphere', () => {
  const tile={face:0,level:5,column:16,row:16};
  const [a,b,c,d]=[[0,0],[1,0],[0,1],[1,1]].map(([u,v])=>{
    const normal=tileNormal(tile,u,v);
    return normal.map(value=>value*100/normal[0]);
  });
  const grid=Float64Array.from([...a,...b,...c,...d]);
  for(const [u,v] of [[.25,.4],[.8,.6],[1,.5]]){
    const normal=tileNormal(tile,u,v);
    const expected=100/normal[0]-100;
    assert.ok(Math.abs(terrainGridHeight(normal,tile,1,grid,100)-expected)<1e-9);
  }
});
