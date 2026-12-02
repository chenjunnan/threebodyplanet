import test from 'node:test';
import assert from 'node:assert/strict';
import { makeSave, decodeSave, encodeSave, migratePose, readSave, writeSave } from '../src/expedition/persistence.ts';
import { generatePois } from '../src/expedition/poi.ts';
import { QUESTS } from '../src/expedition/chapter-one.ts';
import { QuestManager } from '../src/expedition/quests.ts';
const identity={runId:'archive',worldId:'world',sourceHash:'a'.repeat(64),seed:8,
  environmentHash:'b'.repeat(64),archiveRange:[0,4500]};
const pois=generatePois(identity,{radiusM:2000000,waterLevelM:null,height:()=>5});
const quests=new QuestManager(QUESTS);
const state={quests:quests.snapshot(),discovered:[],records:[],markers:[],elapsedS:65,navigation:null};
const pose=migratePose({latitudeDeg:4,longitudeDeg:7,heightM:2,camera:'third'});

test('versioned saves round-trip, migrate position and isolate each archive source',()=>{
  const cache=new Map();
  const storage={getItem:k=>cache.get(k)??null,setItem:(k,v)=>cache.set(k,v)};
  const save=makeSave(identity,pose,250,state,pois);
  assert.equal(save.player.latitudeDeg,4);
  assert.equal(writeSave(storage,save),true);
  assert.deepEqual(decodeSave(encodeSave(save),identity,pois),save);
  assert.deepEqual(readSave(storage,identity,pois),{present:true,save});
  for(const patch of [{runId:'archive2'},{worldId:'other'},{sourceHash:'x'},{environmentHash:'x'},{seed:19}]){
    assert.equal(decodeSave(encodeSave(save),{...identity,...patch},pois),null);
  }
});

test('rejects corruption, invalid rewards, unknown versions and duplicate records',()=>{
  const save=makeSave(identity,pose,250,state,pois);
  assert.equal(decodeSave('{',identity,pois),null);
  assert.equal(decodeSave(encodeSave(save).replace('250','251'),identity,pois),null);
  assert.equal(decodeSave(encodeSave({...save,schema:'future'}),identity,pois),null);
  assert.equal(decodeSave(encodeSave({...save,progress:{...save.progress,exp:999}}),identity,pois),null);
  const poiId=pois[0].id, rec={poiId,gameSeconds:2,archiveT:200,archived:null};
  const repeated=makeSave(identity,pose,250,{...state,discovered:[poiId],records:[rec,rec]},pois);
  assert.equal(decodeSave(encodeSave(repeated),identity,pois),null);
});
