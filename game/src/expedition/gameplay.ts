import type { Scene } from '@babylonjs/core/scene';
import type { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { environmentPoint, type Scenario } from '../api';
import { environmentField, weatherState } from '../environment';
import type { Site } from '../player-motion';
import type { TerrainManager } from '../terrain-manager';
import type { PlayerSave } from '../save';
import { Campaign } from './campaign';
import type { Poi } from './poi';
import { PoiRenderer } from './poi-renderer';
import { ExpeditionMap, ExpeditionUi } from './ui';
import { decodeSave, encodeSave, makeSave, migratePose, readSave, writeSave,
  type GameSave, type SavedPose, type SaveIdentity } from './persistence';
import type { ArchivedReadings } from './records';
import { QUESTS } from './chapter-one';
import type { AssetManager } from '../art/asset-manager';
import type { SurfaceStyle } from '../surface-material';
import { QuestManager } from './quests';

interface Hooks {
  site():Site; heading():number; pose():SavedPose; archiveTime():number; apply(save:GameSave):void;
  teleport(site:Site):void; holdInput():void;
}

export class ExpeditionGame {
  readonly campaign:Campaign;
  readonly restored:GameSave|null;
  readonly pose:SavedPose;
  private readonly renderer:PoiRenderer;
  private readonly ui:ExpeditionUi;
  private readonly map:ExpeditionMap;
  private readonly terrain:TerrainManager;
  private readonly identity:SaveIdentity;
  private readonly hooks:Hooks;
  private readonly life:AbortSignal;
  private readonly prompt:HTMLElement;
  private readonly mapHost:HTMLElement;
  private readonly project;
  private readonly distance;
  private readonly readArchive;
  private feet:Vector3|null=null;
  private mapVisible=true;
  constructor(scene:Scene,assets:AssetManager,terrain:TerrainManager,scenario:Scenario,identity:SaveIdentity,legacy:PlayerSave|null,
    canvas:HTMLCanvasElement,prompt:HTMLElement,host:HTMLElement,life:AbortSignal,hooks:Hooks,
    private readonly observing=false){
    this.terrain=terrain;this.identity=identity;this.hooks=hooks;this.life=life;this.prompt=prompt;
    this.mapHost=canvas.parentElement!;
    const height=(site:Site)=>terrain.elevation(site.latitude,site.longitude);
    this.campaign=new Campaign(identity,{radiusM:scenario.radius_m,height,
      waterLevelM:scenario.has_surface_water||scenario.water_surface_visible?scenario.sea_level_m:null},()=>this.save());
    const {present,save}=observing?{present:false,save:null}:
      readSave(localStorage,identity,this.campaign.fixed);
    this.restored=save;this.pose=save?.player??migratePose(legacy);
    if(save)this.campaign.restore(save.campaign);
    if(present&&!save)this.campaign.message='探索存档无法读取 · 已恢复为新章节';
    this.renderer=new PoiRenderer(scene,assets);
    this.ui=new ExpeditionUi(this.campaign,{holdInput:hooks.holdInput,exportSave:()=>this.export(),
      importSave:file=>void this.import(file),restart:()=>this.restart()},host);
    this.map=new ExpeditionMap(canvas,this.campaign,scenario,height,hooks.site,hooks.heading,hooks.teleport,life);
    this.project=(site:Site)=>terrain.project(site.latitude,site.longitude);
    this.distance=(poi:Poi)=>{
      if(!this.feet)return Infinity;
      const [x,y,z]=this.project(poi.site);
      return Math.hypot(x-this.feet.x,y-this.feet.y,z-this.feet.z);
    };
    this.readArchive=(poi:Poi,t:number)=>this.sample(poi,t);
  }
  show(visible:boolean){this.ui.show(visible&&!this.observing);this.mapHost.hidden=!visible||!this.mapVisible}
  get opened(){return this.ui.opened}
  close(){this.ui.hide()}
  toggleScanner(){if(!this.observing)this.ui.toggle('scanner')}
  toggleJournal(){if(!this.observing)this.ui.toggle('journal')}
  toggleMap(hudVisible:boolean){this.mapVisible=!this.mapVisible;this.mapHost.hidden=!hudVisible||!this.mapVisible}
  cancelScan(){this.campaign.cancelScan()}
  interact(){if(!this.observing)this.campaign.interact(this.hooks.site(),this.distance,performance.now())}
  place(site:Site,heading:number){if(!this.observing)this.campaign.place(site,heading)}
  blocked(site:Site,clearance:number){return this.campaign.blocked(site,clearance)}
  blocksCamera(x:number,z:number){return this.renderer.blocksCamera(x,z)}
  tick(feet:Vector3,nowMs:number,yaw:number,quality:number){
    this.feet=feet;
    const site=this.hooks.site(),c=this.campaign;
    if(!this.observing)c.tick(site,this.distance,nowMs,this.hooks.archiveTime(),this.readArchive);
    const active=c.scanner.activeId;
    this.renderer.update(c.visible,c.focus?.access==='BASE_RELAY'?c.base.id:c.focus?.id??null,c.scanned,
      this.project,active&&c.byId(active)?.access==='BASE_RELAY'?c.base.id:active,c.scanner.progress,
      `${this.terrain.projectionVersion}/${c.version}`,quality);
    const prompt=c.prompt;
    if(this.prompt.textContent!==prompt)this.prompt.textContent=prompt;
    this.ui.update(site,yaw);
    if(!this.mapHost.hidden)this.map.draw(site);
  }
  async sample(poi:Poi,t:number):Promise<ArchivedReadings|null>{
    const e=await environmentPoint(this.identity.runId,t,poi.site.latitude,poi.site.longitude,{
      heightM:this.terrain.support(poi.site.latitude,poi.site.longitude)+1.64,elevationDeg:28,azimuthDeg:0,
    },AbortSignal.any([this.life,AbortSignal.timeout(6000)]));
    if(e.result_sha256!==this.identity.environmentHash||Math.abs(e.t_s-t)>1e-6)return null;
    const optics=e.atmospheric_optics_v3;
    const bound=optics?.source.initial_state_sha256===this.identity.sourceHash&&
      optics.source.result_sha256===this.identity.environmentHash&&optics.source.t_s===t;
    const temp=environmentField(e,'surface_temperature'),pressure=environmentField(e,'surface_pressure'),
      east=environmentField(e,'eastward_wind'),north=environmentField(e,'northward_wind'),weather=weatherState(e);
    return {resultHash:this.identity.environmentHash,opticsHash:bound?optics.optics_sha256:null,archiveT:t,
      temperatureK:temp.value,pressurePa:pressure.value,windMps:east.value===null||north.value===null?null:Math.hypot(east.value,north.value),
      weather:weather.state,visibleStars:bound&&optics.status==='PARAMETERIZED'?optics.stars.filter(s=>s.display_disk).map(s=>s.id):null,
      qualities:[...new Set([temp.quality,pressure.quality,east.quality,north.quality,weather.quality])]};
  }
  private snapshot(){return makeSave(this.identity,this.hooks.pose(),this.hooks.archiveTime(),
    this.campaign.snapshot(),this.campaign.fixed)}
  save(){return !this.observing&&writeSave(localStorage,this.snapshot())}
  private export(){
    const url=URL.createObjectURL(new Blob([encodeSave(this.snapshot())],{type:'application/json'}));
    const link=document.createElement('a');link.href=url;link.download=`${this.identity.runId}-p23.json`;
    link.click();setTimeout(()=>URL.revokeObjectURL(url),3000);
  }
  private async import(file:File){
    try{
      const save=file.size<=160000?decodeSave(await file.text(),this.identity,this.campaign.fixed):null;
      if(!save){this.campaign.setMessage('存档无效或来自其他世界，当前进度已保留');return}
      if(!writeSave(localStorage,save)){this.campaign.setMessage('浏览器拒绝写入存档');return}
      this.campaign.restore(save.campaign);this.hooks.apply(save);this.campaign.setMessage('已导入探索存档');this.ui.hide();
    }catch{this.campaign.setMessage('无法读取存档文件')}
  }
  private restart(){
    const state={quests:new QuestManager(QUESTS).snapshot(),discovered:[],records:[],markers:[],elapsedS:0,navigation:null};
    const save=makeSave(this.identity,migratePose(null),this.identity.archiveRange[0],state,this.campaign.fixed);
    if(!writeSave(localStorage,save)){this.campaign.setMessage('浏览器拒绝写入存档');return}
    this.campaign.restore(state);this.hooks.apply(save);this.campaign.setMessage('已重新开始第一章');this.ui.hide();
  }
  surface(style:SurfaceStyle){this.renderer.surface(style)}
  get activeScan(){return this.campaign.scanner.activeId!==null}
  get scannerOpen(){return this.ui.scannerOpen}
  get artDiagnostics(){return this.renderer.diagnostics}
  get shadowCasters(){return this.renderer.meshes}
  get scanCount(){return this.campaign.scanned.size}
  get markerCount(){return this.campaign.markersCount}
  diagnostics(){
    const c=this.campaign,target=c.target;
    return {target:target?{key:target.key,latitude:target.site.latitude,longitude:target.site.longitude}:null,
      tracked:c.quests.tracked,models:this.renderer.count,activeScan:c.scanner.activeId!==null,status:c.quests.states.map(q=>q.status),
      progress:c.total};
  }
  dispose(){this.renderer.dispose();this.ui.dispose();this.map.dispose()}
}
