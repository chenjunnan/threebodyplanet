import assert from 'node:assert/strict';
import test from 'node:test';
import {WebGLFrameTimer} from '../src/webgl-frame-timer.ts';

test('GPU queries are polled asynchronously and discarded on disjoint', () => {
  const deleted = [];
  let id = 0, begun = null, available = false, disjoint = false, reads = 0;
  const gl = {
    QUERY_RESULT_AVAILABLE: 1,
    QUERY_RESULT: 2,
    getExtension: () => ({TIME_ELAPSED_EXT: 3, GPU_DISJOINT_EXT: 4}),
    isContextLost: () => false,
    createQuery: () => ({id: ++id}),
    beginQuery: (_, query) => {assert.equal(begun, null);begun = query;},
    endQuery: () => {assert.ok(begun);begun = null;},
    getParameter: () => disjoint,
    getQueryParameter: (_, parameter) => {
      if (parameter === 1) return available;
      reads++;
      return 5e6;
    },
    deleteQuery: query => deleted.push(query.id),
  };
  const timer = WebGLFrameTimer.create({getContext: () => gl});
  assert.ok(timer);
  for (let i = 0; i < 5; i++) {
    timer.begin();
    assert.deepEqual(timer.end(), []);
  }
  assert.equal(id, 4);
  assert.equal(reads, 0);
  disjoint = true;
  available = true;
  assert.deepEqual(timer.end(), []);
  assert.deepEqual(deleted, [1,2,3,4]);
  assert.equal(reads, 0);
  disjoint = false;
  timer.begin();
  assert.deepEqual(timer.end(), [5]);
  assert.equal(reads, 1);
  timer.dispose();
  assert.deepEqual(deleted, [1,2,3,4,5]);
});
