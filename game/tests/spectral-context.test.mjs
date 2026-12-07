import assert from 'node:assert/strict';
import test from 'node:test';
import {spectralContext} from '../src/spectral-context.ts';

const source={t_s:234000,latitude_deg:-.89528,longitude_deg:179.998,height_m:5637};

test('the display can hold the last local spectrum during one slow refresh',()=>{
  assert.equal(spectralContext(source,234075,-.89528,-179.998,5637),'current');
  assert.equal(spectralContext(source,234140,-.89528,-179.998,5637),'refreshing');
  assert.equal(spectralContext(source,234240,-.89528,-179.998,5637),'expired');
});

test('a moved or teleported observer cannot reuse a spectrum past the spatial bounds',()=>{
  assert.equal(spectralContext(source,234001,-.79,-179.998,5637),'expired');
  assert.equal(spectralContext(source,234001,-.89528,-179.998,6100),'expired');
  assert.equal(spectralContext(source,234001,-.89528,179.88,5637),'expired');
});
