import { BASE, CHAPTER_NAME, QUESTS } from './chapter-one';
import type { Campaign } from './campaign';
import { geodesic, type Poi } from './poi';
import { discoveryReward, type ScanRecord } from './records';
import { objectiveKey, type QuestStatus } from './quests';
import type { Site } from '../player-motion';
import type { Scenario } from '../api';
import { wrapLongitudeDeg } from '../physics';

const categories:Record<Poi['kind'],string>={BASE:'信标',MARKER:'玩家标记',MINERAL:'矿物',LANDFORM:'地貌',RELIC:'遗迹',ANOMALY:'环境'};
const statuses:Record<QuestStatus,string>={LOCKED:'未解锁',AVAILABLE:'可接取',ACTIVE:'进行中',COMPLETED:'待领取',REWARDED:'已领取'};
const labels=['北','东北','东','东南','南','西南','西','西北'];
const element=<K extends keyof HTMLElementTagNameMap>(tag:K,text?:string)=>{
  const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;
};
const button=(text:string,action:()=>void)=>{const b=element('button',text);b.type='button';b.onclick=action;return b};

export interface PanelActions {holdInput():void; exportSave():void; importSave(file:File):void; restart():void}
export class ExpeditionUi {
  private readonly campaign:Campaign;
  private readonly actions:PanelActions;
  private readonly HUD:HTMLElement;
  private readonly panel:HTMLElement;
  private readonly objective=element('div');
  private readonly action=element('div');
  private readonly total=element('div');
  private readonly bearing=element('div');
  private readonly arrow=element('span','↑');
  private readonly distance=element('span');
  private readonly notice=element('div');
  private readonly meter=element('progress');
  private readonly body=element('div');
  private readonly title=element('h2');
  private readonly close:HTMLButtonElement;
  private readonly importInput=element('input');
  private view:'scanner'|'journal'|null=null;
  private last=-1;
  private filter='ALL';
  private confirmingRestart=false;
  constructor(campaign:Campaign,actions:PanelActions,host:HTMLElement){
    this.campaign=campaign;this.actions=actions;
    this.HUD=element('aside');this.HUD.id='expedition-hud';this.HUD.hidden=true;
    const heading=element('h2','首章勘察');
    const switches=element('div');switches.className='expedition-toolbar';
    switches.append(button('任务日志 · J',()=>this.toggle('journal')),button('扫描器 · Tab',()=>this.toggle('scanner')));
    this.action.id='quest-action';this.objective.id='quest-objective';this.bearing.id='quest-bearing';
    this.arrow.className='quest-arrow';this.bearing.append(this.arrow,this.distance);
    this.total.id='expedition-total';this.notice.id='expedition-notice';this.notice.setAttribute('aria-live','polite');
    this.meter.max=1;this.meter.hidden=true;this.meter.setAttribute('aria-label','扫描进度');
    this.HUD.append(heading,this.objective,this.bearing,this.action,this.meter,this.notice,this.total,switches);
    this.panel=element('section');this.panel.id='expedition-panel';this.panel.hidden=true;
    this.panel.setAttribute('aria-labelledby','expedition-title');
    this.title.id='expedition-title';this.close=button('关闭 · Esc',()=>this.hide());
    const header=element('header');header.append(this.title,this.close);
    this.body.className='expedition-panel-body';
    this.importInput.type='file';this.importInput.accept='.json,application/json';this.importInput.hidden=true;
    this.importInput.onchange=()=>{const file=this.importInput.files?.[0];if(file)this.actions.importSave(file);this.importInput.value=''};
    this.panel.append(header,this.body,this.importInput);
    host.append(this.HUD,this.panel);
  }
  get opened(){return this.view!==null}
  get scannerOpen(){return this.view==='scanner'}
  show(visible:boolean){this.HUD.hidden=!visible;if(!visible)this.hide()}
  hide(){this.view=null;this.confirmingRestart=false;this.panel.hidden=true;this.actions.holdInput()}
  toggle(panel:'scanner'|'journal'){
    if(this.view===panel){this.hide();return}
    this.actions.holdInput();if(document.pointerLockElement)document.exitPointerLock();
    this.view=panel;this.panel.hidden=false;
    if(panel==='scanner')this.campaign.command({kind:'USE_TOOL',target:'scanner'});
    this.drawPanel();this.close.focus({preventScroll:true});
  }
  openJournal(){if(this.view!=='journal')this.toggle('journal')}
  private handin(kind:'SUBMIT_REPORT'|'USE_TOOL',target:string){
    this.campaign.command({kind,target});this.drawPanel();
  }
  update(site:Site,yaw:number){
    const c=this.campaign;
    this.meter.hidden=!c.scanner.activeId;this.meter.value=c.scanner.progress;
    const target=c.target;
    const g=target?geodesic(site,target.site,c.radiusM):null;
    const location=g?`${g.distanceM<1000?`${Math.round(g.distanceM)} m`:`${(g.distanceM/1000).toFixed(1)} km`} · ${labels[Math.round(g.bearingDeg/45)%8]} ${Math.round(g.bearingDeg)}°`:'';
    if(this.distance.textContent!==location)this.distance.textContent=location;
    this.arrow.hidden=!g;
    if(g)this.arrow.style.transform=`rotate(${Math.round(g.bearingDeg-yaw*180/Math.PI)}deg)`;
    if(this.last===c.version)return;
    this.last=c.version;
    const {exp,data,level}=c.total;
    this.total.textContent=`Lv.${level} · ${exp} EXP · ${data} 数据点`;
    this.notice.textContent=c.message;
    this.action.replaceChildren();
    const quests=c.quests.states,tracked=quests.find(q=>q.id===c.quests.tracked);
    const next=quests.find(q=>q.status==='COMPLETED')??(tracked?.status==='ACTIVE'?tracked:quests.find(q=>q.status==='AVAILABLE'));
    const def=QUESTS.find(q=>q.id===next?.id);
    this.objective.textContent=def?def.name+' · '+(c.quests.target?.label??statuses[next!.status]):'章节已完成 · 可继续探索';
    if(target?.access==='BASE_RELAY')this.objective.textContent+=' · 着陆信标远程中继';
    if(next?.status==='AVAILABLE')this.action.append(button('接取 '+def!.name,()=>c.command({kind:'ACCEPT',target:next.id})));
    if(next?.status==='COMPLETED')this.action.append(button('领取 '+def!.name+' 奖励',()=>{
      c.command({kind:'CLAIM',target:next.id});if(next.id==='report')this.openJournal();
    }));
    if(c.quests.target?.kind==='SUBMIT_REPORT'&&c.quests.target.target==='sky')
      this.action.append(button('保存观测报告',()=>this.openJournal()));
    if(c.quests.target?.target==='chapter-review')this.action.append(button('确认章节报告',()=>this.openJournal()));
    if(c.navigation)this.action.append(button('取消导航',()=>c.navigate(null)));
    if(this.opened)this.drawPanel();
  }
  private result(poi:Poi,record?:ScanRecord){
    const section=element('article');
    section.append(element('h3',poi.title),element('p',poi.description),element('div',
      `GAME_GENERATED_CONTENT · ${categories[poi.kind]} · ${poi.rarity} · ${poi.site.latitude.toFixed(6)}°, ${poi.site.longitude.toFixed(6)}°`));
    if(poi.quest)section.append(element('div','关联任务 · '+(QUESTS.find(q=>q.id===poi.quest)?.name??poi.quest)));
    if(!record){section.append(element('p','已发现，靠近后按 E 扫描。'));return section}
    section.append(element('div',`游戏时间 ${record.gameSeconds.toFixed(1)} s · 归档时间 ${record.archiveT.toFixed(1)} s`));
    const a=record.archived;
    const metric=(v:number|null,unit:string)=>v===null?'未提供':`${v.toFixed(1)} ${unit}`;
    const archive=a?`地表 ${metric(a.temperatureK,'K')} · 气压 ${metric(a.pressurePa,'Pa')} · 风 ${metric(a.windMps,'m/s')} · ${a.weather}`:'归档环境不可用';
    section.append(element('div','ARCHIVED_ENVIRONMENT_DATA · '+archive));
    if(a){
      section.append(element('small',`${a.qualities.join(' / ')} · 环境 ${a.resultHash.slice(0,12)}${a.opticsHash?' · 光学 '+a.opticsHash.slice(0,12):''}`));
      if(poi.key==='sky')section.append(element('p',a.visibleStars===null?'可见星盘状态不可用。':
        a.visibleStars.length?`此次记录 ${a.visibleStars.length}/3 颗可见星盘（${a.visibleStars.join('、')}）。`:'此次归档时刻没有可见星盘，已记录遮挡。'));
    }
    const r=discoveryReward(poi);
    section.append(element('div',`GAME_REWARD · ${r.exp} EXP · ${r.data} 数据点`));
    return section;
  }
  private drawPanel(){
    const c=this.campaign;
    this.body.replaceChildren();
    if(this.view==='scanner'){
      this.title.textContent='探索扫描器';
      this.body.append(element('p','关闭面板，靠近目标并按 E 启动扫描，留在范围内直至完成。'));
      const poi=(c.lastScan&&c.byId(c.lastScan))||c.focus;
      if(poi&&c.discovered.has(poi.id))this.body.append(this.result(poi,c.records.find(r=>r.poiId===poi.id)));
      return;
    }
    this.title.textContent=CHAPTER_NAME;
    const cleared=c.quests.states.find(q=>q.id==='report')?.status==='REWARDED';
    if(cleared){const totals=c.total;const result=element('p',
      `章节完成 · ${c.records.length} 份扫描 · ${totals.exp} EXP · ${totals.data} 数据点 · 已解锁边缘测区`);
      result.id='chapter-summary';this.body.append(result)}
    const target=c.quests.target;
    if(target?.kind==='SUBMIT_REPORT'&&target.target==='sky')this.body.append(button('确认并保存观测报告',()=>this.handin('SUBMIT_REPORT','sky')));
    if(target?.target==='chapter-review')this.body.append(button('确认第一章勘察报告',()=>this.handin('USE_TOOL','chapter-review')));
    const filters=element('div');filters.className='expedition-toolbar';
    for(const [id,name] of [['ALL','全部'],['TASK','任务'],['MINERAL','矿物'],['LANDFORM','地貌'],['RELIC','遗迹'],['ANOMALY','环境']])
      filters.append(button(name!,()=>{this.filter=id!;this.drawPanel()}));
    this.body.append(filters);
    if(this.filter==='ALL'||this.filter==='TASK')for(const [i,state] of c.quests.states.entries()){
      if(state.status==='LOCKED')continue;
      const q=QUESTS[i]!;
      const row=element('article');row.dataset.quest=state.id;row.dataset.status=state.status;
      row.append(element('h3',q.name+' · '+statuses[state.status]),element('p',q.description));
      const goals=element('ul');
      for(const goal of q.objectives)goals.append(element('li',(state.done.includes(objectiveKey(goal))?'✓ ':'○ ')+goal.label));
      row.append(goals,element('div',`奖励 ${q.reward.exp} EXP · ${q.reward.data} 数据点`));
      if(state.status==='ACTIVE')row.append(button('追踪 '+q.name,()=>c.command({kind:'TRACK',target:q.id})));
      if(state.status==='AVAILABLE')row.append(button('接取 '+q.name,()=>{c.command({kind:'ACCEPT',target:q.id});this.hide()}));
      if(state.status==='COMPLETED')row.append(button('领取 '+q.name+' 奖励',()=>c.command({kind:'CLAIM',target:q.id})));
      this.body.append(row);
    }
    for(const id of c.discovered){
      const poi=c.byId(id);if(!poi||!(this.filter==='ALL'||this.filter===poi.kind))continue;
      this.body.append(this.result(poi,c.records.find(r=>r.poiId===id)));
    }
    const storage=element('div');storage.className='expedition-toolbar';
    storage.append(button('导出存档',()=>this.actions.exportSave()),button('导入存档',()=>this.importInput.click()));
    if(this.confirmingRestart){
      storage.append(element('span','重新开始会清空这个世界的本地探索进度。'),
        button('确认重新开始',()=>this.actions.restart()),
        button('保留当前进度',()=>{this.confirmingRestart=false;this.drawPanel()}));
    }else storage.append(button('重新开始本章…',()=>{this.confirmingRestart=true;this.drawPanel()}));
    this.body.append(storage);
  }
  dispose(){this.HUD.remove();this.panel.remove()}
}

export class ExpeditionMap {
  private readonly canvas:HTMLCanvasElement;
  private readonly campaign:Campaign;
  private readonly base:HTMLCanvasElement;
  private readonly context:CanvasRenderingContext2D;
  private readonly origin:Site={latitude:0,longitude:0};
  private readonly zoomButton:HTMLButtonElement;
  private marks:{poi:Poi;x:number;y:number;hidden:boolean}[]=[];
  private key='';
  private zoom=0;
  constructor(canvas:HTMLCanvasElement,campaign:Campaign,scenario:Scenario,height:(site:Site)=>number,
    site:()=>Site,teleport:(site:Site)=>void,signal:AbortSignal){
    this.canvas=canvas;this.campaign=campaign;this.context=canvas.getContext('2d')!;
    const base=this.base=document.createElement('canvas');base.width=96;base.height=48;
    const context=base.getContext('2d')!,image=context.createImageData(96,48);
    for(let y=0;y<48;y++)for(let x=0;x<96;x++){
      const latitude=90-(y+.5)/48*180,longitude=-180+(x+.5)/96*360;
      const row=Math.min(23,Math.floor((1+Math.sin(latitude*Math.PI/180))*12)),col=Math.floor(x/2);
      const elevation=scenario.regions?.[row*48+col]?.elevation_m??height({latitude,longitude});
      const wet=scenario.water_surface_visible===true&&elevation<scenario.sea_level_m;
      const high=elevation>scenario.parameters.relief_m*.45;
      image.data.set(wet?[10,55,90,255]:high?[155,145,132,255]:elevation>0?[118,96,76,255]:[72,68,64,255],(y*96+x)*4);
    }
    context.putImageData(image,0,0);
    this.zoomButton=button('任务区域',()=>this.setZoom((this.zoom+1)%3,site()));
    canvas.parentElement!.append(this.zoomButton);
    canvas.addEventListener('wheel',event=>{
      event.preventDefault();this.setZoom(Math.max(0,Math.min(2,this.zoom+(event.deltaY<0?1:-1))),site());
    },{signal,passive:false});
    canvas.addEventListener('click',event=>{
      const bounds=canvas.getBoundingClientRect();if(!bounds.width||!bounds.height)return;
      const x=(event.clientX-bounds.left)/bounds.width*canvas.width,y=(event.clientY-bounds.top)/bounds.height*canvas.height;
      const mark=this.marks.find(m=>Math.hypot(x-m.x,y-m.y)<(m.hidden?13:8));
      if(mark&&!event.shiftKey){this.campaign.navigate(mark.poi);return}
      if(this.zoom&&!event.shiftKey){this.campaign.navigate(null);return}
      const [lat,lon]=this.unproject(x,y);
      teleport({latitude:Math.max(-89.9,Math.min(89.9,lat)),longitude:wrapLongitudeDeg(lon)});
    },{signal});
  }
  private setZoom(zoom:number,site:Site){
    this.zoom=zoom;this.origin.latitude=site.latitude;this.origin.longitude=site.longitude;this.key='';
    this.zoomButton.textContent=['任务区域','附近详情','全局地图'][zoom]!;
  }
  private get bounds(){
    const degrees=(this.zoom===1?2400:520)*180/(Math.PI*this.campaign.radiusM);
    return this.zoom?[this.origin.latitude+degrees*.27,this.origin.longitude-degrees*.5,
      degrees*.54,degrees/Math.max(.1,Math.cos(this.origin.latitude*Math.PI/180))]:[90,-180,180,360];
  }
  private point(site:Site){
    const [north,west,height,width]=this.bounds as [number,number,number,number];
    const longitude=wrapLongitudeDeg(site.longitude-west-180)+180;
    return [longitude/width*this.canvas.width,(north-site.latitude)/height*this.canvas.height] as const;
  }
  private unproject(x:number,y:number){
    const [north,west,height,width]=this.bounds as [number,number,number,number];
    return [north-y/this.canvas.height*height,west+x/this.canvas.width*width] as const;
  }
  draw(player:Site){
    const [x,y]=this.point(player),c=this.campaign,{width,height}=this.canvas;
    if(this.zoom&&(x<8||x>width-8||y<8||y>height-8))this.setZoom(this.zoom,player);
    const [px,py]=this.point(player),cache=`${Math.round(px)}/${Math.round(py)}/${c.version}`;
    if(cache===this.key)return;
    this.key=cache;
    const ctx=this.context;
    if(!this.zoom)ctx.drawImage(this.base,0,0,width,height);
    else{
      const [lat,lon]=this.unproject(width/2,height/2);
      const a=Math.max(0,Math.min(95,Math.floor((wrapLongitudeDeg(lon)+180)/360*96)));
      const b=Math.max(0,Math.min(47,Math.floor((90-lat)/180*48)));
      ctx.drawImage(this.base,a,b,1,1,0,0,width,height);
    }
    ctx.strokeStyle='#ffffff44';ctx.beginPath();
    for(let i=0;i<=8;i++){ctx.moveTo(0,i*height/8);ctx.lineTo(width,i*height/8)}
    for(let i=0;i<=12;i++){ctx.moveTo(i*width/12,0);ctx.lineTo(i*width/12,height)}
    ctx.stroke();
    const target=c.target,pois=[c.base,...c.markers.map(p=>c.byId(p.id)!),...c.fixed.filter(p=>p.kind!=='BASE'&&c.discovered.has(p.id))];
    if(target&&!pois.includes(target))pois.push(target);
    this.marks=[];
    const circle=(x:number,y:number,r:number,color:string,outline=false)=>{
      ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);
      if(outline){ctx.strokeStyle=color;ctx.stroke()}else{ctx.fillStyle=color;ctx.fill()}
    };
    for(const p of pois){
      const [mx,my]=this.point(p.site),hidden=p!==c.base&&p.kind!=='MARKER'&&!c.discovered.has(p.id);
      if(mx<0||mx>width||my<0||my>height)continue;
      if(!this.zoom&&p.kind!=='BASE'&&p.kind!=='MARKER'&&p!==target&&this.marks.some(m=>Math.hypot(m.x-mx,m.y-my)<8))continue;
      this.marks.unshift({poi:p,x:mx,y:my,hidden});
      circle(mx,my,hidden?10:4,hidden?'#ffb475':c.scanned.has(p.id)?'#90f0b0':p.key===BASE?'#7dd5ff':'#c8b5fc',hidden);
      if(p===target&&!hidden)circle(mx,my,7,'#ffb475',true);
    }
    if(px>=0&&px<=width&&py>=0&&py<=height)circle(px,py,4,'#ffd35a');
  }
  dispose(){this.zoomButton.remove()}
}
