import assert from 'node:assert/strict';
import test from 'node:test';
import {Quaternion,Vector3} from '@babylonjs/core/Maths/math.vector.js';
import {footprintSlope,contactTranslation,rockTilt} from '../src/art/rock-placement.ts';

const corners=[[-.5,0,-.5],[.5,0,-.5],[.5,0,.5],[-.5,0,.5]];
test('terrain contact rotates the authored footprint uphill with bounded penetration',()=>{
  for(const degrees of [0,15,30,45,55]){
    const grade=Math.tan(degrees*Math.PI/180);
    const [dx,dz]=footprintSlope(corners.map(([x,,z])=>[x,grade*x,z]));
    const tilt=rockTilt(dx,dz,.9,35*Math.PI/180);
    const rotation=Quaternion.RotationAxis(Vector3.Forward(),tilt);
    const offsets=corners.map(point=>{
      const rotated=Vector3.FromArray(point);
      rotated.rotateByQuaternionToRef(rotation,rotated);
      return grade*rotated.x-rotated.y;
    });
    const fit=contactTranslation(offsets,1);
    assert.ok(fit.accepted);
    assert.ok(tilt<=35*Math.PI/180);
    if(fit.accepted){
      assert.ok(fit.largestGap<=.42);
      assert.ok(fit.translation-Math.max(...offsets)>=-.24);
    }
  }
});

test('partly unsupported contacts on a ledge are rejected',()=>{
  assert.equal(contactTranslation([0,.04,-.7,.07],1).accepted,false);
});
