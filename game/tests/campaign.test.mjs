import test from 'node:test';
import assert from 'node:assert/strict';
import { Campaign } from '../src/expedition/campaign.ts';
import { geodesic } from '../src/expedition/poi.ts';

const source={worldId:'playable-world',sourceHash:'b'.repeat(64),seed:61};
const field={radiusM:6.4e6,waterLevelM:null,height:()=>90};
const flush=()=>new Promise(resolve=>queueMicrotask(resolve));

test('campaign events complete chapter and survive leaving the mesh streaming area',async()=>{
  let commits=0;
  const campaign=new Campaign(source,field,()=>commits++);
  let now=0;
  const arrive=(key)=>{
    const site=campaign.byKey(key).site;
    const distance=p=>geodesic(site,p.site,field.radiusM).distanceM;
    campaign.tick(site,distance,now,100,async()=>null);
    return {site,distance};
  };
  const scan=async key=>{
    const {site,distance}=arrive(key);
    campaign.interact(site,distance,now);
    assert.ok(campaign.scanner.activeId);
    now+=2500;arrive(key);await flush();
  };
  const event=(kind,target)=>campaign.command({kind,target});
  event('ACCEPT','landing');event('USE_TOOL','scanner');await scan('landing-beacon');event('CLAIM','landing');
  event('ACCEPT','survey');for(const key of ['mineral','landform','relic'])await scan(key);
  event('CLAIM','survey');event('ACCEPT','sky');await scan('sky');
  event('SUBMIT_REPORT','sky');event('CLAIM','sky');event('ACCEPT','report');
  const {site,distance}=arrive('landing-beacon');
  campaign.interact(site,distance,now);
  event('USE_TOOL','chapter-review');event('CLAIM','report');event('CLAIM','report');
  assert.deepEqual(campaign.quests.states.map(q=>q.status),['REWARDED','REWARDED','REWARDED','REWARDED','AVAILABLE']);
  assert.equal(campaign.records.length,5);assert.ok(commits>10);
  const totals=campaign.total;
  campaign.tick({latitude:45,longitude:-170},()=>Infinity,now,100,async()=>null);
  assert.equal(campaign.visible.length,0);assert.equal(campaign.records.length,5);
  const restored=new Campaign(source,field,()=>{});restored.restore(campaign.snapshot());
  assert.deepEqual(restored.total,totals);assert.deepEqual(restored.quests.unlocks,['frontier']);
});
