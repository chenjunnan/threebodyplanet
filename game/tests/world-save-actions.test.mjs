import assert from 'node:assert/strict';
import {test} from 'node:test';
import {deleteWorldSaves} from '../src/world-save-actions.ts';

test('world archive deletion cannot remove an unrelated browser save',()=>{
  const h='a'.repeat(64),e='b'.repeat(64),other='c'.repeat(64);
  const legacy='threebody:p1:player:archive';
  const chosen='threebody:p23:archive:'+h+':'+e;
  const sibling='threebody:p23:archive:'+h+':'+other;
  const values=new Map([[legacy,JSON.stringify({runId:'archive',sourceHash:other})],
    [chosen,'current'],[sibling,'different environment'],['threebody:p1:player:another','another']]);
  const storage={getItem:k=>values.get(k)??null,removeItem:k=>values.delete(k)};
  const identity={run_id:'archive',initial_state_sha256:h,environment_result_sha256:e};
  assert.equal(deleteWorldSaves(storage,identity),1);
  assert.deepEqual([...values.keys()],[legacy,sibling,'threebody:p1:player:another']);
  values.set(legacy,JSON.stringify({runId:'archive',sourceHash:h}));
  assert.equal(deleteWorldSaves(storage,identity),1);
  assert.equal(deleteWorldSaves(storage,identity),0);
});
