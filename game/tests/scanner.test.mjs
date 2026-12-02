import test from 'node:test';
import assert from 'node:assert/strict';
import {Scanner} from '../src/expedition/scanner.ts';
import {progression} from '../src/expedition/records.ts';
const sample={id:'vein',kind:'MINERAL',rangeM:5,durationS:1.5,rarity:'稀有'};

test('scans use elapsed time, cancel on abandoning a target and complete once',()=>{
  const scanner=new Scanner();
  assert.equal(scanner.start(sample,6,0),false);
  assert.equal(scanner.start(sample,5,300),true);
  assert.equal(scanner.tick(3,1050),null);
  assert.equal(scanner.progress,.5);
  assert.deepEqual(scanner.tick(5.01,1700),{kind:'INTERRUPTED',id:'vein'});
  assert.equal(scanner.start(sample,2,3000),true);
  assert.deepEqual(scanner.tick(2,4550),{kind:'COMPLETE',id:'vein'});
  assert.equal(scanner.tick(2,4551),null);
});

test('discovery rewards are derived once per ID and level uses total experience',()=>{
  const entry={poiId:'vein',gameSeconds:1,archiveT:480,archived:null};
  assert.deepEqual(progression({exp:87,data:2},[entry,entry],new Map([['vein',sample]])),
    {exp:111,data:10,level:2});
});
