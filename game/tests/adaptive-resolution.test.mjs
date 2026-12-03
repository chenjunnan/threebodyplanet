import assert from 'node:assert/strict';
import test from 'node:test';
import { AdaptiveResolution } from '../src/adaptive-resolution.ts';

test('adaptive resolution responds to sustained pressure, uses hysteresis and respects its bounds', () => {
  const control = new AdaptiveResolution(200);
  const sample = (frame, count) => {
    let result;
    for (let i = 0; i < count; i++) result = control.sample(frame, 1.5);
    return result;
  };
  assert.equal(sample(50, 3), 1.5);
  assert.ok(sample(50, 4) > 1.5);
  assert.equal(sample(130, 30), 1.5 * 1.6);
  assert.equal(sample(32, 20), 1.5 * 1.6);
  assert.equal(sample(1000, 30), 1.5 * 1.6);
  assert.equal(sample(16, 120), 1.5);
  control.reset();
  assert.equal(sample(16, 1), 1.5);
});
