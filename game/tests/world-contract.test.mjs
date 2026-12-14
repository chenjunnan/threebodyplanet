import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
import {decodeOrbitField, validateManifest} from '../src/world-contract.ts';
import {geodeticUnit, localFrame, localToEcef} from '../src/physics.ts';

const names = ['A04', 'A07', 'S01', 'S03', 'T01', 'T03', 'T04-band'];
for (const name of names) test(`P239 archived contract ${name}`, async () => {
  const base = new URL(`../../docs/integration/p239-fixtures/${name}/`, import.meta.url);
  const read = async path => JSON.parse(await readFile(new URL(path, base), 'utf8'));
  const manifest = await read('manifest.json');
  const snapshot = await read('snapshot.json');
  const expected = {
    ...snapshot.identity, ...snapshot.provenance,
    environment_result_sha256: snapshot.provenance.environment_sha256,
  };
  assert.equal(validateManifest(manifest, expected), manifest);
  assert.throws(() => validateManifest(manifest, {...expected, revision_id: 'mismatch'}));
  const field = await read('orbit.json');
  const body = await readFile(new URL('orbit.f64le', base));
  const payload = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
  const state = await decodeOrbitField(payload, field, manifest.orbit_sha256);
  assert.equal(state.length, field.shape[0] * field.shape[1]);
  assert.ok(state[0] <= snapshot.t_s);
  const altered = payload.slice(0);
  new Uint8Array(altered)[0] ^= 1;
  await assert.rejects(() => decodeOrbitField(altered, field, manifest.orbit_sha256), /PAYLOAD_HASH/);
  assert.equal(snapshot.surface.temperature.unit, 'K');
  assert.equal(snapshot.orbit.body_ids.join(','), 'star-1,star-2,star-3');
});

test('local observation axes are east, up, north in metres', () => {
  const frame = localFrame(0, 0, 100, 7);
  assert.deepEqual(geodeticUnit(0, 0), [1, 0, 0]);
  assert.deepEqual(localToEcef(frame, 1, 2, 3), [109, 1, 3]);
});

test('D10 cold rock distribution is bound to the revision and verified before use',async()=>{
  const {validateRockPrior}=await import('../src/world-contract.ts');
  const {bareRockCandidate}=await import('../src/art/detail-positions.ts');
  const fixture=new URL('../../docs/development/p2310-evidence/gate5/cold-rock/D10-manifest.json',import.meta.url);
  const manifest=JSON.parse(await readFile(fixture,'utf8'));
  const prior=manifest.rock_distribution_prior;
  await validateRockPrior(manifest,prior);
  await validateRockPrior({});
  assert.deepEqual([0,1,2,3,4].map(h=>bareRockCandidate(prior,h)),[false,true,true,true,false]);
  assert.equal(bareRockCandidate(undefined,1),false);
  await assert.rejects(()=>validateRockPrior(manifest),/SOURCE_MISMATCH/);
  await assert.rejects(()=>validateRockPrior(manifest,{...prior,ice_candidate_modulus:1}),/SOURCE_MISMATCH/);
  const fake={...prior,source_sha256:'a'.repeat(64)};
  await assert.rejects(()=>validateRockPrior({...manifest,rock_distribution_prior:fake},fake),/HASH_MISMATCH/);
});
