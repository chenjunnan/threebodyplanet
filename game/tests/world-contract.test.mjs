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
