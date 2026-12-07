import { CONTENT_VERSION, contentHash, type ContentSource, type Poi } from './poi.ts';
import { QuestManager, validQuestState } from './quests.ts';
import { QUESTS } from './chapter-one.ts';
import { discoveryReward, progression, type ScanRecord } from './records.ts';
import type { CampaignState } from './campaign';
import type { PlayerSave } from '../save';

export const SAVE_SCHEMA='p23-game-save-v1';
export interface SaveIdentity extends ContentSource {runId:string; environmentHash:string; archiveRange:[number,number]}
export interface SavedPose {latitudeDeg:number;longitudeDeg:number;heightM:number;camera:'first'|'third';
  cameraDistanceM:number;yaw:number;pitch:number;heading?:number}
export interface GameSave {
  schema:typeof SAVE_SCHEMA; identity:SaveIdentity; contentVersion:typeof CONTENT_VERSION;
  player:SavedPose; archiveT:number; campaign:CampaignState;
  progress:{exp:number;data:number;level:number;claimed:string[];unlocked:string[];journal:string[];scanned:string[]};
}
type Store=Pick<Storage,'getItem'|'setItem'>;
const hex=/^[\da-f]{64}$/i;
const finite=(v:unknown,min=-Infinity,max=Infinity):v is number=>
  typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const arr=(v:unknown,max:number):v is unknown[]=>Array.isArray(v)&&v.length<=max;
const optionalNumber=(v:unknown)=>v===null||finite(v);

export function migratePose(old:PlayerSave|null):SavedPose{
  return {latitudeDeg:old?.latitudeDeg??0,longitudeDeg:old?.longitudeDeg??0,heightM:old?.heightM??2,
    camera:old?.camera??'third',cameraDistanceM:old?.cameraDistanceM??6.3,yaw:0,pitch:0};
}
export const gameSaveKey=(identity:SaveIdentity)=>
  `threebody:p23:${identity.runId}:${identity.sourceHash}:${identity.environmentHash}`;
function ledger(state:CampaignState,fixed:readonly Poi[]){
  const manager=new QuestManager(QUESTS,state.quests),pois=new Map(fixed.map(p=>[p.id,p]));
  const scanned=state.records.map(r=>r.poiId);
  const claimed=[...manager.states.filter(q=>q.status==='REWARDED').map(q=>'quest:'+q.id)];
  for(const id of scanned){
    const poi=pois.get(id);
    if(poi&&discoveryReward(poi).exp)claimed.push('scan:'+id);
  }
  return {...progression(manager.reward,state.records,pois),claimed,unlocked:manager.unlocks,
    journal:[...state.discovered],scanned};
}
export function makeSave(identity:SaveIdentity,player:SavedPose,archiveT:number,campaign:CampaignState,fixed:readonly Poi[]):GameSave{
  return {schema:SAVE_SCHEMA,identity,contentVersion:CONTENT_VERSION,player,archiveT,campaign,progress:ledger(campaign,fixed)};
}
export function encodeSave(save:GameSave):string {
  const body=JSON.stringify(save);
  // Corruption check for a local file. Imported progress is also validated against the generated world.
  return JSON.stringify({checksum:contentHash(body).toString(16),save});
}
function validRecord(r:ScanRecord,identity:SaveIdentity){
  const [start,end]=identity.archiveRange;
  if(!r||typeof r.poiId!=='string'||!finite(r.gameSeconds,0)||!finite(r.archiveT,start,end))return false;
  const a=r.archived;
  if(a===null)return true;
  return !!a&&a.resultHash===identity.environmentHash&&a.archiveT===r.archiveT&&
    (a.opticsHash===null||typeof a.opticsHash==='string'&&hex.test(a.opticsHash))&&
    [a.temperatureK,a.pressurePa,a.windMps].every(optionalNumber)&&
    typeof a.weather==='string'&&a.weather.length<=64&&arr(a.qualities,8)&&
    a.qualities.every(x=>typeof x==='string'&&x.length<=64)&&
    (a.visibleStars===null||arr(a.visibleStars,3)&&new Set(a.visibleStars).size===a.visibleStars.length&&
      a.visibleStars.every(x=>typeof x==='string'&&/^star-[1-3]$/.test(x)));
}
export function decodeSave(raw:string,identity:SaveIdentity,fixed:readonly Poi[]):GameSave|null{
  if(raw.length>160000)return null;
  try{
    const {checksum,save}=JSON.parse(raw) as {checksum:string;save:GameSave};
    const source=save?.identity;
    if(!source||save.schema!==SAVE_SCHEMA||save.contentVersion!==CONTENT_VERSION||
      !['runId','worldId','sourceHash','environmentHash','seed'].every(k=>source[k as keyof SaveIdentity]===identity[k as keyof SaveIdentity])||
      !same(source.archiveRange,identity.archiveRange)||contentHash(JSON.stringify(save)).toString(16)!==checksum)return null;
    const p=save.player,c=save.campaign;
    if(!p||!finite(p.latitudeDeg,-89.9,89.9)||!finite(p.longitudeDeg,-180,180)||!finite(p.heightM,0,82)||
      !['first','third'].includes(p.camera)||!finite(p.cameraDistanceM,2.2,13)||!finite(p.yaw,-Math.PI,Math.PI)||
      (p.heading!==undefined&&!finite(p.heading,-Math.PI,Math.PI))||
      !finite(p.pitch,-1.35,1.35)||!finite(save.archiveT,...identity.archiveRange)||!c||!finite(c.elapsedS,0))return null;
    if(!validQuestState(c.quests,QUESTS)||!arr(c.markers,6)||!arr(c.discovered,fixed.length+6)||
      !arr(c.records,fixed.length+6))return null;
    const all=new Set(fixed.map(p=>p.id));
    for(const [index,m] of c.markers.entries()){
      if(!m||m.id!==`marker-${index+1}`||!m.site||!finite(m.site.latitude,-89.9,89.9)||
        !finite(m.site.longitude,-180,180)||!finite(m.elevationM))return null;
      all.add(m.id);
    }
    const ids=new Set(c.discovered);
    if(ids.size!==c.discovered.length||[...ids].some(id=>!all.has(id))||
      c.navigation!==null&&(!all.has(c.navigation)||fixed.some(p=>p.id===c.navigation&&p.quest&&p.kind!=='BASE'&&
        c.quests.quests.find(q=>q.id===p.quest)?.status==='LOCKED')))return null;
    if(c.records.some(r=>!validRecord(r,identity)||!ids.has(r.poiId)||r.gameSeconds>c.elapsedS)||
      new Set(c.records.map(r=>r.poiId)).size!==c.records.length)return null;
    for(const q of c.quests.quests)for(const objective of q.done){
      const [kind,target]=objective.split(':'),poi=fixed.find(m=>m.key===target);
      if((kind==='SCAN_TARGET'&&(!poi||!c.records.some(r=>r.poiId===poi.id)))||
        (kind==='DISCOVER_POI'&&(!poi||!ids.has(poi.id))))return null;
    }
    if(!same(save.progress,ledger(c,fixed)))return null;
    return save;
  }catch{return null}
}

export function readSave(storage:Store,identity:SaveIdentity,fixed:readonly Poi[]){
  try{
    const raw=storage.getItem(gameSaveKey(identity));
    return {present:raw!==null,save:raw===null?null:decodeSave(raw,identity,fixed)};
  }catch{return {present:false,save:null}}
}
export function writeSave(storage:Store,save:GameSave):boolean{
  try{storage.setItem(gameSaveKey(save.identity),encodeSave(save));return true}catch{return false}
}
