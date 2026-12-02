import assert from 'node:assert/strict';
import test from 'node:test';
import { QUESTS, BASE } from '../src/expedition/chapter-one.ts';
import { QuestManager, validQuestState } from '../src/expedition/quests.ts';

test('quest events activate ordered multi-goal tasks, unlock and award once',()=>{
  const quests=new QuestManager(QUESTS);
  assert.equal(quests.dispatch({kind:'ACCEPT',target:'survey'}),false);
  assert.equal(quests.dispatch({kind:'ACCEPT',target:'landing'}),true);
  assert.equal(quests.target.target,BASE);
  const event={kind:'VISIT_REGION',target:BASE};
  assert.equal(quests.dispatch(event),true);
  assert.equal(quests.dispatch(event),false);
  quests.dispatch({kind:'USE_TOOL',target:'scanner'});
  assert.equal(quests.dispatch({kind:'CLAIM',target:'landing'}),false);
  quests.dispatch({kind:'SCAN_TARGET',target:BASE});
  assert.equal(quests.completed[0].status,'COMPLETED');
  assert.equal(quests.dispatch({kind:'CLAIM',target:'landing'}),true);
  assert.equal(quests.dispatch({kind:'CLAIM',target:'landing'}),false);
  assert.deepEqual(quests.reward,{exp:40,data:10});
  assert.equal(quests.states[1].status,'AVAILABLE');
  const persisted=quests.snapshot();
  assert.ok(validQuestState(persisted,QUESTS));
  assert.deepEqual(new QuestManager(QUESTS,persisted).snapshot(),persisted);
  persisted.quests[1].status='REWARDED';
  assert.equal(validQuestState(persisted,QUESTS),false);
  assert.equal(new QuestManager(QUESTS).states[1].status,'LOCKED');
});
