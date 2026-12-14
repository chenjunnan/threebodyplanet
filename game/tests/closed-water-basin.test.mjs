import assert from 'node:assert/strict';
import test from 'node:test';
import {basinLevelAt} from '../src/closed-water-basin.ts';

test('the archived reservoir applies only inside its connected cells, across the antimeridian',()=>{
  const basin={model:'p2310_closed_water_basin_v1',latitude_deg:0,longitude_deg:179.99,
    spacing_deg:.02,half_cells:2,spans:[[2,2,4]],level_m:12,source_sha256:'a'.repeat(64)};
  assert.equal(basinLevelAt(basin,0,179.99),12);
  assert.equal(basinLevelAt(basin,0,-179.99),12);
  assert.equal(basinLevelAt(basin,0,-179.97),null);
  assert.equal(basinLevelAt(basin,.03,179.99),null);
  assert.equal(basinLevelAt(null,0,179.99),null);
});

test('D01 paired archive keeps the receiver below the sill and the intervening row dry',async()=>{
  const {readFile}=await import('node:fs/promises');
  const path=new URL('../../docs/development/p2310-evidence/gate1/basin/D01-paired.json',import.meta.url);
  const {basin}=JSON.parse(await readFile(path,'utf8'));
  const at=(row,column)=>basinLevelAt(basin,basin.latitude_deg+(row-24)*basin.spacing_deg,
    basin.longitude_deg+(column-24)*basin.spacing_deg);
  assert.equal(at(24,24),basin.spill_saddle_m);
  assert.equal(at(26,24),null);
  assert.equal(at(27,24),basin.receiver.level_m);
  assert.ok(at(27,24)<at(24,24));
  assert.equal(basin.receiver.retained_kg+basin.retained_kg,basin.inventory_kg);
});
