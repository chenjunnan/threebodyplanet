import { BASE, QUESTS } from './chapter-one.ts';
import { type Poi, type ContentSource, geodesic, generatePois, PoiIndex, type TerrainQuery } from './poi.ts';
import { QuestManager, type QuestEvent, type QuestState } from './quests.ts';
import { discoveryReward, progression, type ArchivedReadings, type ScanRecord } from './records.ts';
import { Scanner } from './scanner.ts';
import { moveOnSurface, type Site } from '../player-motion.ts';

const MARKER_LIMIT=6;
export interface PlayerMarker {id:string; site:Site; elevationM:number}
export interface CampaignState {
  quests:QuestState; discovered:string[]; records:ScanRecord[]; markers:PlayerMarker[];
  elapsedS:number; navigation:string|null;
}
const markerPoi=(mark:PlayerMarker):Poi=>({id:mark.id,key:mark.id,kind:'MARKER',site:mark.site,
  elevationM:mark.elevationM,appearance:'beacon',scanId:'player-waypoint',title:'探索信标',
  description:'你放置的导航标记。',rarity:'常见',map:'ALWAYS',rangeM:5,durationS:1.05,access:'GROUND',quest:null});

export class Campaign {
  readonly fixed:readonly Poi[];
  readonly radiusM:number;
  readonly scanner=new Scanner();
  private readonly terrain:TerrainQuery;
  private index:PoiIndex;
  private all=new Map<string,Poi>();
  private lastSite:Site|null=null;
  private cachedNear:Poi[]=[];
  private revision=0;
  private totalRevision=-1;
  private cachedTotal={exp:0,data:0,level:1};
  private generation=0;
  private savingScan=false;
  private beginMs=performance.now();
  private oldElapsed=0;
  private readonly changed:()=>void;
  quests=new QuestManager(QUESTS);
  discovered=new Set<string>();
  scanned=new Set<string>();
  records:ScanRecord[]=[];
  markers:PlayerMarker[]=[];
  navigation:string|null=null;
  focus:Poi|null=null;
  message='';
  lastScan:string|null=null;
  constructor(source:ContentSource,terrain:TerrainQuery,changed:()=>void){
    this.terrain=terrain;this.radiusM=terrain.radiusM;this.changed=changed;
    this.fixed=generatePois(source,terrain);
    this.index=new PoiIndex(this.radiusM,this.fixed);
    for(const poi of this.fixed)this.all.set(poi.id,poi);
  }
  byId(id:string){return this.all.get(id)}
  byKey(key:string){return this.fixed.find(p=>p.key===key)}
  get version(){return this.revision}
  get total(){
    if(this.totalRevision!==this.revision){
      this.cachedTotal=progression(this.quests.reward,this.records,this.all);
      this.totalRevision=this.revision;
    }
    return this.cachedTotal;
  }
  get base(){return this.fixed[0]!}
  get markersCount(){return this.markers.length+1}
  get elapsedS(){return this.oldElapsed+(performance.now()-this.beginMs)/1000}
  get visible(){return this.cachedNear.filter(p=>this.unlocked(p)&&(p.kind==='BASE'||p.access!=='BASE_RELAY')).slice(0,8)}
  get target(){
    return (this.navigation&&this.byId(this.navigation))||this.byKey(this.quests.target?.target??'')||
      (this.quests.states[0]?.status==='AVAILABLE'?this.base:null);
  }
  unlocked(poi:Poi){
    if(!poi.quest||poi.kind==='BASE')return true;
    return this.quests.states.some(state=>state.id===poi.quest&&state.status!=='LOCKED');
  }
  private notify(persist=true){this.revision++;if(persist)this.changed()}
  setMessage(message:string){this.message=message;this.notify(false)}
  private changeQuest(event:QuestEvent){
    const was=this.quests.completed.length;
    const ok=this.quests.dispatch(event);
    if(ok&&this.quests.completed.length>was)this.message='任务完成 · 在日志领取奖励';
    return ok;
  }
  command(event:QuestEvent){
    if(!this.changeQuest(event))return;
    if(event.kind==='ACCEPT'||event.kind==='TRACK')this.navigation=null;
    if(event.kind==='ACCEPT'){
      for(const p of this.fixed){
        if(this.discovered.has(p.id))this.changeQuest({kind:'DISCOVER_POI',target:p.key});
        if(this.scanned.has(p.id))this.changeQuest({kind:'SCAN_TARGET',target:p.key});
      }
    }
    if(event.kind==='CLAIM'){
      const q=QUESTS.find(q=>q.id===event.target)!;
      this.message=`已领取 ${q.reward.exp} EXP · ${q.reward.data} 数据点`;
    }
    this.notify();
  }
  navigate(poi:Poi|null){
    if(poi&&!this.unlocked(poi))return;
    this.navigation=poi?.id??null;this.notify();
  }
  snapshot():CampaignState{return {quests:this.quests.snapshot(),discovered:[...this.discovered],
    records:this.records.slice(),markers:this.markers.slice(),elapsedS:this.elapsedS,navigation:this.navigation}}
  restore(state:CampaignState){
    this.generation++;this.scanner.cancel();this.savingScan=false;
    this.quests=new QuestManager(QUESTS,state.quests);
    this.discovered=new Set(state.discovered);this.records=state.records.slice();
    this.scanned=new Set(state.records.map(r=>r.poiId));this.markers=state.markers.slice();
    const pois=[...this.fixed,...this.markers.map(markerPoi)];
    this.all=new Map(pois.map(p=>[p.id,p]));this.index=new PoiIndex(this.radiusM,pois);
    this.navigation=state.navigation;this.oldElapsed=state.elapsedS;this.beginMs=performance.now();
    this.lastSite=null;this.cachedNear=[];this.focus=null;this.lastScan=null;this.notify(false);
  }
  place(site:Site,heading:number){
    if(this.markers.length>=MARKER_LIMIT){this.message='已达到探索信标上限';this.notify(false);return}
    const target=moveOnSurface(site,Math.sin(heading)*2.2,Math.cos(heading)*2.2,this.radiusM);
    if(this.blocked(target,.55))return;
    const id=`marker-${this.markers.length+1}`,mark={id,site:target,elevationM:this.terrain.height(target)};
    this.markers.push(mark);
    const poi=markerPoi(mark);this.all.set(id,poi);this.index.add(poi);this.lastSite=null;
    this.message='已放置探索信标';this.notify();
  }
  blocked(site:Site,clearance:number){
    return this.cachedNear.some(p=>this.unlocked(p)&&p.access!=='BASE_RELAY'&&
      geodesic(site,p.site,this.radiusM).distanceM<.35+clearance);
  }
  interact(site:Site,dist:(p:Poi)=>number,nowMs:number){
    if(this.savingScan||this.scanner.activeId)return;
    const baseDistance=geodesic(site,this.base.site,this.radiusM).distanceM;
    if(baseDistance<=this.base.rangeM&&this.quests.states.some(q=>q.id==='report'&&q.status==='ACTIVE')){
      this.command({kind:'RETURN_TO_BEACON',target:BASE});
      this.command({kind:'SUBMIT_REPORT',target:BASE});return;
    }
    const poi=this.focus;
    if(!poi)return;
    const target=this.quests.target;
    if(this.scanned.has(poi.id)&&!(target?.kind==='SCAN_TARGET'&&target.target===poi.key)){
      this.lastScan=poi.id;this.message='已扫描 · 记录已保留';this.notify(false);return;
    }
    if(this.scanner.start(poi,dist(poi),nowMs)){this.message='';this.notify(false)}
  }
  cancelScan(){
    if(!this.scanner.activeId)return;
    this.scanner.cancel();this.message='扫描中断';this.notify(false);
  }
  tick(site:Site,dist:(p:Poi)=>number,nowMs:number,archiveT:number,
    sample:(p:Poi,t:number)=>Promise<ArchivedReadings|null>){
    if(!this.lastSite||geodesic(site,this.lastSite,this.radiusM).distanceM>=8){
      this.lastSite=site;
      this.cachedNear=this.index.near(site,150).sort((a,b)=>geodesic(site,a.site,this.radiusM).distanceM-
        geodesic(site,b.site,this.radiusM).distanceM);
    }
    let focus:Poi|null=null,nearest=Infinity,dirty=false;
    const objective=this.quests.target;
    const prioritized=objective?this.byKey(objective.target):undefined;
    for(const p of this.cachedNear){
      if(!this.unlocked(p)||p.access==='BASE_RELAY'&&p.kind!=='BASE'&&p.id!==prioritized?.id)continue;
      const distance=geodesic(site,p.site,this.radiusM).distanceM;
      if(distance<=18&&!this.discovered.has(p.id)){
        this.discovered.add(p.id);this.changeQuest({kind:'DISCOVER_POI',target:p.key});
        if(p.kind!=='BASE'&&p.kind!=='MARKER')this.message='发现 '+p.title;
        dirty=true;
      }
      if(distance<=12){
        for(const kind of ['REACH_LOCATION','VISIT_REGION','RETURN_TO_BEACON'] as const){
          if(this.changeQuest({kind,target:p.key}))dirty=true;
        }
      }
      if(distance<=p.rangeM+.15){
        const local=dist(p), priority=local-(p.id===prioritized?.id?5:0);
        if(local<=p.rangeM&&priority<nearest){nearest=priority;focus=p}
      }
    }
    this.focus=focus;
    const active=this.scanner.activeId;
    if(active){
      const p=this.all.get(active)!;
      const result=this.scanner.tick(dist(p),nowMs);
      if(result?.kind==='INTERRUPTED'){this.message='扫描中断 · 已超出范围';this.notify(false)}
      if(result?.kind==='COMPLETE')void this.finish(p,archiveT,sample);
    }
    if(dirty)this.notify();
  }
  private async finish(poi:Poi,archiveT:number,sample:(p:Poi,t:number)=>Promise<ArchivedReadings|null>){
    this.savingScan=true;
    const generation=this.generation, gameSeconds=this.elapsedS;
    let archived:ArchivedReadings|null=null;
    try{archived=await sample(poi,archiveT)}catch{/* The game record explicitly marks archive data unavailable. */}
    if(generation!==this.generation)return;
    this.savingScan=false;this.lastScan=poi.id;
    const fresh=!this.scanned.has(poi.id);
    if(fresh){
      this.scanned.add(poi.id);this.discovered.add(poi.id);
      this.records.push({poiId:poi.id,gameSeconds,archiveT,archived});
    }
    this.message='扫描完成 · '+poi.title;
    const reward=discoveryReward(poi);
    if(fresh&&reward.exp)this.message+=` · +${reward.exp} EXP`;
    this.changeQuest({kind:'DISCOVER_POI',target:poi.key});this.changeQuest({kind:'SCAN_TARGET',target:poi.key});
    this.notify();
  }
  get prompt(){
    if(this.scanner.activeId)return `扫描 ${Math.floor(this.scanner.progress*100)}%`;
    if(this.savingScan)return '扫描完成 · 读取归档记录…';
    if(this.focus?.kind==='BASE'&&this.quests.states.some(q=>q.id==='report'&&q.status==='ACTIVE'))
      return 'E 向着陆信标提交勘察记录';
    if(this.focus&&!this.scanned.has(this.focus.id))return this.focus.kind==='BASE'?'E 扫描探索信标':`E 扫描${this.focus.title}`;
    return this.message;
  }
}
