import type { Poi } from './poi';
import type { Reward } from './quests';

export interface ArchivedReadings {
  resultHash:string; opticsHash:string|null; archiveT:number;
  temperatureK:number|null; pressurePa:number|null; windMps:number|null; weather:string;
  visibleStars:string[]|null; qualities:string[];
}
export interface ScanRecord {
  poiId:string; gameSeconds:number; archiveT:number; archived:ArchivedReadings|null;
}
export const discoveryReward=(poi:Poi):Reward=>{
  if(poi.kind==='BASE'||poi.kind==='MARKER')return {exp:0,data:0};
  return {exp:poi.rarity==='稀有'?24:poi.rarity==='少见'?16:12,data:poi.rarity==='稀有'?8:4};
};

export function progression(reward:Reward,records:readonly ScanRecord[],pois:ReadonlyMap<string,Poi>){
  let exp=reward.exp,data=reward.data;
  const issued=new Set<string>();
  for(const record of records){
    const poi=pois.get(record.poiId);
    if(!poi||issued.has(poi.id))continue;
    issued.add(poi.id);
    const grant=discoveryReward(poi);exp+=grant.exp;data+=grant.data;
  }
  return {exp,data,level:1+Math.floor(exp/100)};
}
