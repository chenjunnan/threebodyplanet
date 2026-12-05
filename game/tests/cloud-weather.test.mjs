import assert from 'node:assert/strict';
import test from 'node:test';
import {buildWeatherAtlas,buildCloudDetail} from '../src/clouds/weather-atlas.ts';

test('weather atlases conserve average modulation only in source-supported cells',()=>{
  const input={grid:[2,4],targetWidth:64,seed:245,active:[true,false,true,true,false,true,false,false]};
  const a=buildWeatherAtlas(input),b=buildWeatherAtlas(input);
  assert.deepEqual(a,b);
  assert.deepEqual([a.width,a.height],[64,32]);
  const sums=new Array(8).fill(0);
  for(let y=0;y<a.height;y++)for(let x=0;x<a.width;x++){
    sums[Math.floor(y/16)*4+Math.floor(x/16)]+=a.texture[y*a.width+x];
  }
  for(let i=0;i<sums.length;i++){
    if(input.active[i])assert.ok(Math.abs(sums[i]-128*16*16)<=1);
    else assert.equal(sums[i],0);
  }
  assert.ok(new Set(a.texture).size>16);
});

test('three-dimensional cellular erosion is varied and seed-reproducible',()=>{
  const a=buildCloudDetail(16,214);
  assert.equal(a.length,4096);
  assert.deepEqual(a,buildCloudDetail(16,214));
  assert.notDeepEqual(a,buildCloudDetail(16,215));
  assert.ok(new Set(a).size>16);
});
