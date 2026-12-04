import {FreeCamera} from '@babylonjs/core/Cameras/freeCamera';
import {Engine} from '@babylonjs/core/Engines/engine';
import {Light} from '@babylonjs/core/Lights/light';
import {SpotLight} from '@babylonjs/core/Lights/spotLight';
import {Vector3} from '@babylonjs/core/Maths/math';
import {Scene} from '@babylonjs/core/scene';
import {bodies,environmentPoint,worldReadiness,listRuns,scenario,trajectory,type EnvironmentPoint,type OpticalView,type Scenario,type WorldReadiness,type Body,type TrajectoryPoint} from './api';
import {environmentField,formatField,surfaceStyle,weatherState} from './environment';
import {OpticalSkyVisual} from './optics-visual';
import {length, sub, wrapLongitudeDeg} from './physics';
import {loadPlayer,storePlayer} from './save';
import {surfacePalette} from './surface-material';
import {TerrainManager} from './terrain-manager';
import {WeatherVisual} from './weather-visual';
import {Astronaut} from './astronaut';
import {ThirdPersonCamera} from './third-person-camera';
import {PlayerMotion, type Site} from './player-motion';
import {Flight, FLIGHT_SPEEDS, interpolateSystem, synchronousReference} from './flight';
import {FlightVisual, JetpackVisual} from './flight-visual';
import {ExpeditionGame} from './expedition/gameplay';
import type {GameSave, SavedPose} from './expedition/persistence';
import {ShadowProxies} from './shadow-proxies';
import {PerformanceMonitor} from './performance-monitor';
import {AdaptiveResolution} from './adaptive-resolution';
import {AssetManager} from './art/asset-manager';
import {LandscapeDetails} from './art/landscape-details';
import {CloseLighting} from './art/close-lighting';
import type { DefaultRenderingPipeline } from '@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/defaultRenderingPipeline';

interface Ui{canvas:HTMLCanvasElement;chooser:HTMLElement;runs:HTMLSelectElement;state:HTMLElement;hud:HTMLElement;map:HTMLElement;crosshair:HTMLElement;time:HTMLInputElement;timeText:HTMLElement;play:HTMLButtonElement;speed:HTMLSelectElement;movementSpeed:HTMLSelectElement;quality:HTMLSelectElement}
type Metrics=ReturnType<PerformanceMonitor['snapshot']>;
declare global {
 interface Window {
  __P1_GAME_READY__?:boolean;
  __P1_METRICS__?:Metrics;
  __P1_DIAGNOSTICS__?:{
   runId:string;latitudeDeg:number;longitudeDeg:number;terrainMeshes:number;uniqueTileKeys:number;
   simulationTimeS:number;terrainHash:string;observation:boolean;
   environmentHash:string|null;webGlVersion:number;firstPerson:boolean;elevationM:number;observerHeightM:number;viewPitchDeg:number;fovDeg:number;
   optics:ReturnType<OpticalSkyVisual['diagnostics']>;
   movement:string;feetM:number;speedMps:number;cameraDistance:number;
   scans:number;markers:number;pendingTiles:number;quality:number;lamp:boolean;viewYaw:number;
   flight?:{mode:string;heightM:number;speedMps:number;clearanceM:number;system:boolean;stars:number};
   renderCamera?:{frame:string;position:number[];rotation:number[];fovDeg:number};
   expedition:ReturnType<ExpeditionGame['diagnostics']>;
   art:{assets:ReturnType<AssetManager['stats']>;surface:TerrainManager['surfaceStats'];
    landscape:ReturnType<LandscapeDetails['stats']>;devices:ExpeditionGame['artDiagnostics'];equipment:ReturnType<Astronaut['equipment']['diagnostics']>;suit:ReturnType<Astronaut['diagnostics']>;reference:boolean;haze:number};
  };
 }
}
function get<T extends HTMLElement>(selector:string):T{const node=document.querySelector<T>(selector);if(!node)throw Error('missing '+selector);return node}
function makeUi(root:HTMLElement):Ui{
 root.innerHTML=[
  '<canvas id="world"></canvas><section id="chooser"><h1>三体星 · 行星探索</h1>',
  '<label>世界及运行 <select id="runs"></select></label>',
  '<button id="refresh-worlds">刷新</button> <a id="game-world-detail" href="/#/game-worlds">游戏世界管理</a>',
  '<button id="enter">进入世界</button><p id="state"></p></section>',
  '<div id="hud" hidden><b id="name"></b> <span id="quality-state"></span>',
  '<div id="position"></div><div id="flight-status" hidden></div><a id="science-link" href="/#/game-worlds">返回游戏世界详情</a> ',
  '<a href="/game/">切换世界</a><details id="science-hud"><summary>归档环境与恒星</summary>',
  '<div id="environment"></div><div id="stars"></div><div id="optics-status"></div>',
  '<div id="weather"></div><div id="material"></div></details><div id="interaction"></div><div class="timeline">',
  '<button id="play">暂停</button><input id="time" type="range"><span id="time-text"></span>',
  '<select id="speed"><option value="1">1×</option><option value="60" selected>60×</option>',
  '<option value="3600">3600×</option></select></div>',
  '<small>WASD · Shift 奔跑 · Space 跳跃 · 方向键调整视角 · 滚轮调镜头 · V 视角 · E 扫描 · N 放信标 · Tab 扫描器 · M 地图 · J 日志 · F 照明 · B 喷气飞行 · H 显隐 HUD · R 重置 · Esc 释放鼠标</small></div>',
  '<aside id="map" hidden><canvas id="map-canvas" width="300" height="160" aria-label="全球传送地图"></canvas>',
  '<div>点标记导航 · 全局空白处传送 · Shift＋点击始终传送</div></aside>',
  '<aside id="settings" hidden><label>画质 <select id="graphics-quality"><option value="1">高</option>',
  '<option value="1.5" selected>中</option><option value="2">低</option></select></label> ',
  '<label><input id="adaptive-resolution" type="checkbox"> 自适应分辨率</label> ',
  '<label>手持外观 <select id="hand-art"><option value="scanner">扫描仪</option>',
  '<option value="lamp">照明设备</option><option value="none">空手</option></select></label>',
  '<label>移动速度 <select id="movement-speed"><option value="1" selected>1×</option>',
  '<option value="10">10×</option><option value="100">100×</option>',
  '<option value="1000">勘察 1000×</option></select></label>',
  '<label>飞行速度 <select id="flight-speed">'+FLIGHT_SPEEDS.map((v,i)=>
    '<option value="'+i+'"'+(i===1?' selected':'')+'>'+v+' m/s'+(i>=6?'（观察辅助）':'')+'</option>'
   ).join('')+'</select></label></aside>',
  '<aside id="world-retired" role="status" hidden>当前世界已移出游戏目录。<a href="/#/game-worlds">返回游戏世界管理</a></aside>',
  '<div id="crosshair" hidden>＋</div>',
 ].join('');
 return{canvas:get('#world'),chooser:get('#chooser'),runs:get('#runs'),state:get('#state'),hud:get('#hud'),map:get('#map'),crosshair:get('#crosshair'),time:get('#time'),timeText:get('#time-text'),play:get('#play'),speed:get('#speed'),movementSpeed:get('#movement-speed'),quality:get('#graphics-quality')};
}

interface Observation {
 time:number;lat:number;lon:number;height:number|null;terrain:string|null;result:string|null;
 elevation:number;azimuth:number;
}
class Game{
 private engine:Engine;private scene:Scene;private camera:FreeCamera;
 private astronaut:Astronaut;private cameraArm:ThirdPersonCamera;private readonly motion=new PlayerMotion();
 private lamp:SpotLight;private assets:AssetManager;
 private readonly flight=new Flight();
 private flightVisual:FlightVisual|null=null;
 private jetpack:JetpackVisual|null=null;
 private track:TrajectoryPoint[]=[];
 private starBodies:Body[]=[];
 private tracking=false;
 private systemView=false;
 private flightNotice='';
 private flightClearance=0;
 private flightGlobal=false;
 private flightLaunchSite:Site|null=null;
 private flightUsedAssist=false;
 private details!:LandscapeDetails;
 private readonly lighting=new CloseLighting();
 private readonly artOptions=new URLSearchParams(location.search);
 private readonly reference=this.artOptions.get('mode')==='optics-reference';
 private readonly profile=new Set((this.artOptions.get('profile')??'').split(',').filter(Boolean));
 private post:DefaultRenderingPipeline|null=null;
 private artDiagnostic:NonNullable<Window['__P1_DIAGNOSTICS__']>['art']|null=null;
 private lastArtDiagnostic=-Infinity;
 private shadows:ShadowProxies;private exploration!:ExpeditionGame;private monitor:PerformanceMonitor;
 private readonly feet=Vector3.Zero();private jumpQueued=false;private quality=1.5;
 private readonly adaptive=new AdaptiveResolution();
 private renderScale=1.5;private adaptiveEnabled=false;
 private envAbort:AbortController|null=null;private saveTimer:number|null=null;private availabilityTimer:number|null=null;
 private retired=false;private checkingAvailability=false;
 private readonly lifetime=new AbortController();
 private terrain!:TerrainManager;private weather!:WeatherVisual;private sc!:Scenario;
 private optics:OpticalSkyVisual;private hash='';
 private t=0;private startT=0;private endT=0;private lat=0;private lon=0;
 private first=false;private playing=true;private hudVisible=true;private keys=new Set<string>();
 private env:EnvironmentPoint|null=null;private lastEnv=-Infinity;private serial=0;private pending=false;
 private lastQuery:{t:number;lat:number;lon:number;view:OpticalView}|null=null;
 private lastFrame=performance.now();
 private groundReference=0;
 private worldElevation=0;
 constructor(private readonly world:WorldReadiness,private ui:Ui,
   private readonly observation:Observation|null){

  const multisample=this.artOptions.get('msaa')==='1';
  this.engine=new Engine(ui.canvas,multisample,{preserveDrawingBuffer:false,stencil:false});
  this.scene=new Scene(this.engine);this.scene.clearColor.set(0,0,0,1);
  this.assets=new AssetManager(this.scene);
  this.camera=new FreeCamera('camera',new Vector3(0,4,-8),this.scene);this.camera.minZ=.05;this.camera.maxZ=500000;this.camera.fov=1.05;
  this.lamp=new SpotLight('suit-lamp',Vector3.Zero(),Vector3.Forward(),1.05,2,this.scene);
  this.lamp.falloffType=Light.FALLOFF_STANDARD;
  this.lamp.diffuse.set(.70,.85,1);this.lamp.range=30;this.lamp.intensity=1.4;
  this.lamp.setEnabled(false);
  this.astronaut=new Astronaut(this.scene,this.assets);
  this.cameraArm=new ThirdPersonCamera(this.camera);
  this.shadows=new ShadowProxies(this.scene);
  this.monitor=new PerformanceMonitor(this.scene);
  this.optics=new OpticalSkyVisual(this.scene,this.reference||this.profile.has('sky'));this.controls();
 }
 get id(){return this.world.run_id}
 async init(){
  const [meta,track]=await Promise.all([bodies(this.id),trajectory(this.id)]);
  const coverage=this.world.coverage_s;
  if(!track.samples.length||!coverage)throw Error('缺少可玩科学归档');
  this.hash=meta.initial_state_sha256;this.starBodies=meta.bodies;
  this.startT=Math.max(coverage[0],track.range_start_s);
  this.endT=Math.min(coverage[1],track.range_end_s);
  if(this.startT>=this.endT)throw Error('M5A 与环境归档没有共同时间覆盖');
  this.t=this.observation?.time??this.startT;
  if(this.t<this.startT||this.t>this.endT)throw Error('观察时间超出已验证归档');
  this.sc=await scenario(this.id,this.t);
  if(this.world.initial_state_sha256!==this.hash||
     this.world.terrain_contract_sha256!==this.sc.terrain_contract_sha256||
     this.world.environment_result_sha256!==this.sc.integrated_environment_result_sha256||
     (this.observation?.terrain&&this.observation.terrain!==this.sc.terrain_contract_sha256)||
     (this.observation?.result&&this.observation.result!==this.sc.integrated_environment_result_sha256)){
    throw Error('世界来源已变化。请刷新世界目录后重新进入');
  }
  const saved=this.observation?null:loadPlayer(this.id,this.hash);
  this.terrain=new TerrainManager(this.scene,this.assets,this.sc,saved?.latitudeDeg??0,saved?.longitudeDeg??0,
   !this.profile.has('surface'),!this.profile.has('ground-normal'));
  this.weather=new WeatherVisual(this.scene,this.reference||this.profile.has('haze'));
  if(this.profile.has('character'))this.astronaut.root.setEnabled(false);
  this.exploration=new ExpeditionGame(this.scene,this.assets,this.terrain,this.sc,{runId:this.id,worldId:this.sc.world_id,
   sourceHash:this.hash,environmentHash:this.sc.integrated_environment_result_sha256,seed:this.sc.parameters.seed,
   archiveRange:[this.startT,this.endT]},saved,get('#map-canvas'),get('#interaction'),get('#app'),this.lifetime.signal,{
    site:()=>this.motion.site,pose:()=>this.pose(),archiveTime:()=>this.t,apply:save=>this.imported(save),
    teleport:site=>{this.relocate(site.latitude,site.longitude);this.save()},holdInput:()=>this.holdInput(),
   },!!this.observation||this.profile.size>0);
  const regions=this.exploration.campaign.fixed.map(p=>p.site);
  this.details=new LandscapeDetails(this.scene,this.assets,this.terrain,this.sc,
   [{latitude:0,longitude:0},...regions.slice(0,-1),regions[0]!,regions.at(-1)!,regions[0]!]);
  if(!this.reference&&this.artOptions.get('post')==='1'){
   const {cinematicPass}=await import('./art/post');this.post=cinematicPass(this.scene,this.camera);
  }
  const pose=this.observation?{
   ...this.exploration.pose,latitudeDeg:this.observation.lat,longitudeDeg:this.observation.lon,
   yaw:this.observation.azimuth*Math.PI/180,pitch:-this.observation.elevation*Math.PI/180,
  }:!saved&&!this.exploration.restored&&this.sc.terrain_statistics?.landing_site?{
   ...this.exploration.pose,latitudeDeg:this.sc.terrain_statistics.landing_site.latitude,
   longitudeDeg:this.sc.terrain_statistics.landing_site.longitude,
  }:this.exploration.pose;
  if(this.observation){this.playing=false;this.ui.play.textContent='播放'}
  this.lat=pose.latitudeDeg;this.lon=pose.longitudeDeg;this.applyPose(pose);
  if(this.exploration.restored){this.t=this.exploration.restored.archiveT;this.playing=false;this.ui.play.textContent='播放'}
  this.terrain.setOrigin(this.lat,this.lon);
  this.setQuality();this.timeline();this.updatePosition(0);
  get('#name').textContent=this.world.name+' · '+this.id+(this.observation?' · 科学观察':'');
  await Promise.all([this.refresh(true),this.terrain.prepare(this.lat,this.lon)]);
  this.lastFrame=performance.now();
  this.monitor.markReady();
  this.engine.runRenderLoop(()=>this.frame());
  this.saveTimer=window.setInterval(()=>this.save(),5000);
  this.availabilityTimer=window.setInterval(()=>void this.checkAvailability(),7000);
  addEventListener('focus',()=>void this.checkAvailability(),{signal:this.lifetime.signal});
  addEventListener('beforeunload',()=>this.save(),{signal:this.lifetime.signal});
  this.exploration.show(true);
  get<HTMLAnchorElement>('#science-link').onclick=()=>{
   this.save();
   const params=new URLSearchParams({
    run:this.id,world:this.world.world_id??'',revision:this.world.revision_id??'',t_s:String(this.t),latitude_deg:String(this.lat),longitude_deg:String(this.lon),
    observer_height_m:String(this.observerHeight()),
    view_elevation_deg:String(-this.camera.rotation.x*180/Math.PI),
    view_azimuth_deg:String(Math.atan2(Math.sin(this.camera.rotation.y),Math.cos(this.camera.rotation.y))*180/Math.PI),
    terrain:this.sc.terrain_contract_sha256,result:this.sc.integrated_environment_result_sha256,
   });
   get<HTMLAnchorElement>('#science-link').href='/?'+params+'#/game-worlds';
  };
  window.__P1_GAME_READY__=true;this.metrics();
 }
 private async checkAvailability(){
  if(this.retired||this.checkingAvailability||document.hidden)return;
  this.checkingAvailability=true;
  try{
   const current=await worldReadiness(this.id,this.lifetime.signal);
   if(!current.trashed)return;
   this.retired=true;
   this.holdInput();this.exploration.cancelScan();this.exploration.show(false);
   this.engine.stopRenderLoop();
   this.envAbort?.abort();
   get('#world-retired').hidden=false;
   const query=new URLSearchParams({run:this.id,list:'trash'});
   get<HTMLAnchorElement>('#world-retired a').href='/?'+query+'#/game-worlds';
   if(document.pointerLockElement)document.exitPointerLock();
  }catch{/* A temporary service failure does not retire the world. */}
  finally{this.checkingAvailability=false}
 }
 private controls(){
  const life={signal:this.lifetime.signal};
  addEventListener('keydown',e=>{
   if(this.retired)return;
   if(e.target instanceof HTMLSelectElement || e.target instanceof HTMLInputElement)return;
   if(e.code==='KeyB'&&!e.repeat&&this.sc&&!this.reference&&!this.exploration?.opened){
    if(this.flight.active)this.returnFromFlight();
    else this.launchFlight();
    return;
   }
   if(this.flight.active&&['KeyE','KeyN','Tab','KeyM','KeyJ'].includes(e.code)){
    e.preventDefault();return;
   }
   if(this.flight.active&&!e.repeat){
    if(e.code==='KeyO'){this.orbitAssist();return}
    if(e.code==='KeyU'&&this.flightGlobal){
     this.systemView=!this.systemView;this.flightUsedAssist=true;return
    }
    if(e.code==='KeyL'||e.code==='KeyR'){this.returnFromFlight();return}
    if(e.code==='BracketRight'||e.code==='BracketLeft'){
     const index=Math.max(0,Math.min(FLIGHT_SPEEDS.length-1,
      this.flight.speedIndex+(e.code==='BracketRight'?1:-1)));
     this.flight.speedIndex=index;get<HTMLSelectElement>('#flight-speed').value=String(index);
    }
   }
   if(this.exploration&&!e.repeat){
    if(e.code==='Tab'){e.preventDefault();this.exploration.toggleScanner();return}
    if(e.code==='KeyJ'){this.exploration.toggleJournal();return}
    if(e.code==='KeyM'){this.exploration.toggleMap(this.hudVisible);return}
    if(e.code==='Escape'&&this.exploration.opened){this.exploration.close();return}
   }
   if(this.exploration?.opened)return;
   if(e.code==='Escape')this.exploration?.cancelScan();
   this.keys.add(e.code);
   if(!e.repeat&&e.code==='KeyV'){this.first=!this.first;this.cameraArm.reset()}
   if(!e.repeat&&e.code==='KeyF')this.lamp.setEnabled(!this.lamp.isEnabled());
   if(!e.repeat&&e.code==='KeyH'){
    this.hudVisible=!this.hudVisible;
    this.ui.hud.hidden=get('#settings').hidden=!this.hudVisible;
    this.exploration?.show(this.hudVisible);
   }
   if(e.code==='Space'){e.preventDefault();if(!e.repeat)this.jumpQueued=true}
   if(!e.repeat&&e.code==='KeyE')this.exploration?.interact();
   if(!e.repeat&&e.code==='KeyN')this.exploration?.place(this.motion.site,this.motion.heading);
   if(!e.repeat && e.code==='KeyR')this.reset();
  },life);
  addEventListener('blur',()=>{this.holdInput();this.exploration?.cancelScan()},life);
  addEventListener('keyup',e=>this.keys.delete(e.code),life);this.ui.canvas.onclick=()=>{if(!this.exploration?.opened)void this.ui.canvas.requestPointerLock()};
  addEventListener('mousemove',e=>{if(document.pointerLockElement!==this.ui.canvas)return;this.camera.rotation.y+=e.movementX*.002;this.camera.rotation.x=Math.max(-1.35,Math.min(1.35,this.camera.rotation.x+e.movementY*.002))},life);
  this.ui.canvas.addEventListener('wheel',event=>{event.preventDefault();this.cameraArm.zoom(event.deltaY)},{...life,passive:false});
  addEventListener('resize',()=>this.engine.resize(),life);
  document.addEventListener('visibilitychange',()=>{this.lastFrame=performance.now()},life);
  this.ui.play.onclick=()=>{this.playing=!this.playing;this.ui.play.textContent=this.playing?'暂停':'播放'};
  this.ui.time.oninput=()=>{this.t=Number(this.ui.time.value);this.playing=false;this.ui.play.textContent='播放';this.optics.setFrame(null);void this.refresh(true)};
  this.ui.quality.onchange=()=>this.setQuality();
  const adaptive=get<HTMLInputElement>('#adaptive-resolution');
  adaptive.onchange=()=>{this.adaptiveEnabled=adaptive.checked;this.resetRenderScale()};
  const hand=get<HTMLSelectElement>('#hand-art');
  hand.onchange=()=>this.astronaut.equipment.select(hand.value);
  const flightSpeed=get<HTMLSelectElement>('#flight-speed');
  flightSpeed.onchange=()=>{this.flight.speedIndex=Number(flightSpeed.value)};
 }
 private launchFlight(){
  this.exploration.cancelScan();
  this.flightNotice='';this.jumpQueued=false;
  const site=this.motion.site;
  this.flightLaunchSite=site;this.flightUsedAssist=false;
  this.flight.begin(site,this.flightSurface(site)+Math.max(.25,this.motion.feetM));
  this.jetpack??=new JetpackVisual(this.scene,this.astronaut.root);
  this.cameraArm.reset();
  if(!this.tracking&&!this.track.length){
   this.tracking=true;
   void trajectory(this.id,2000).then(track=>{this.track=track.samples})
    .catch(()=>{this.flightNotice='系统轨迹不可用'}).finally(()=>{this.tracking=false});
  }
 }
 private returnFromFlight(){
  this.systemView=false;
  this.flight.land(this.flightUsedAssist?this.flightLaunchSite:null);
 }
 private flightSurface(site:Site){
  const h=this.terrain.support(site.latitude,site.longitude);
  return this.flightGlobal?h:this.details.support(site,h);
 }
 private flightCeiling(){
  const r=this.sc.radius_m,positions=interpolateSystem(this.track,this.t),planet=positions?.['planet-1'];
  if(!positions||!planet)return r*2;
  return Math.max(this.sc.parameters.relief_m*2,Math.min(r*40,...this.starBodies
   .filter(body=>body.kind==='STAR'&&positions[body.id]).map(body=>
    length(sub(positions[body.id]!,planet))-body.radius_m-2*r)));
 }
 private orbitAssist(){
  if(this.flight.mode==='Landing')return;
  const {radius_m:r,gravity_m_s2:g,parameters,terrain_model}=this.sc;
  const atmosphere=this.atmosphereHeight();
  const result=synchronousReference(r,g,parameters.rotation_rate_rad_s??0,
   Math.max(parameters.relief_m,atmosphere),terrain_model.geology_profile?.tide.eta_max??null);
  const safe=Math.max(r*.65,this.flight.height+2000);
  const accepted=result.radius!==null&&result.ratio!==null&&result.ratio<=.01
    &&result.radius>r+Math.max(atmosphere,parameters.relief_m)&&result.radius-r<this.flightCeiling()*.95
    &&!!this.track.length;
  this.flightNotice=accepted?result.status+' · 参考速率 '+Math.round(result.speed!)+' m/s':
   result.status+' · 使用安全高度观察辅助';
  this.flightUsedAssist=true;
  this.flight.orbit(accepted?result.radius!-r:Math.min(this.flightCeiling()*.95,safe));
 }
 private atmosphereHeight(){
  const p=this.sc.pressure_pa;
  return p>0?Math.min(this.sc.radius_m*.1,Math.max(this.sc.radius_m*.003,
   14000*Math.log1p(p/100))):0;
 }
 private updateFlight(dt:number,axis:(a:string,b:string)=>number){
  const yaw=this.camera.rotation.y,f=axis('KeyW','KeyS'),s=axis('KeyD','KeyA');
  const previous=this.flightGlobal;
  if(this.flight.speedIndex>=6)this.flightUsedAssist=true;
  this.flight.step({east:Math.sin(yaw)*f+Math.cos(yaw)*s,
   north:Math.cos(yaw)*f-Math.sin(yaw)*s,
   up:Number(this.keys.has('Space'))-Number(this.keys.has('ControlLeft')||this.keys.has('ControlRight')),
   boost:this.keys.has('ShiftLeft')||this.keys.has('ShiftRight'),brake:this.keys.has('KeyX'),
  },dt,{radius:this.sc.radius_m,surface:site=>this.flightSurface(site),ready:this.terrain.pendingCount===0,ceiling:this.flightCeiling()},
  this.atmosphereHeight(),this.sc.parameters.relief_m,this.sc.sea_level_m);
  this.motion.site=this.flight.site;
  this.flightClearance=Math.max(0,this.flight.height-this.flightSurface(this.flight.site));
  const threshold=Math.max(this.sc.radius_m*.013,this.sc.parameters.relief_m*.9);
  this.flightGlobal=this.flight.active&&this.flightClearance>threshold*(previous ? .78 : 1);
  if(previous&&!this.flightGlobal){this.flightVisual?.local();this.systemView=false;this.cameraArm.reset()}
  if(!this.flight.active)this.motion.reset(this.flight.site);
  const status=get('#flight-status');
  status.hidden=!this.flight.active;
  if(this.flight.active){
   const layer=this.systemView?'系统观察 · 标记放大':this.flightGlobal?'行星固定 · 无大气观察近似':'行星固定';
   status.textContent=this.flight.mode+' · 海拔 '+Math.round(this.flight.height)+' m · 净空 '
    +Math.round(this.flightClearance)+' m · 速度 '+Math.round(this.flight.speed)+' m/s · '
    +layer+' · 档位 '+FLIGHT_SPEEDS[this.flight.speedIndex]+' m/s'
    +(this.flight.assisted||this.flight.mode==='Landing'?' · 开发观察辅助':'')+' · '+this.flightNotice
    +' · Space/Ctrl 升降 · [ / ] 调速 · X 制动 · O 参考 · U 系统 · L 返回';
  }
  this.jetpack?.update(this.flight.active,this.flight.active&&this.flight.speed>.4,this.sc.pressure_pa===0);
  if(this.flightGlobal){
   this.flightVisual??=new FlightVisual(this.scene,this.camera,this.sc,this.starBodies);
   const p=this.sc.parameters;
   this.flightVisual.render(this.flight.site,this.flight.height,this.t,this.track,this.systemView,
    p.rotation_axis??[0,0,1],p.rotation_rate_rad_s??0,p.longitude_phase_rad);
   this.lat=this.flight.site.latitude;this.lon=this.flight.site.longitude;
   this.worldElevation=this.flight.height;
  }
 }
 private setQuality(){
  this.quality=Number(this.ui.quality.value);
  this.resetRenderScale();
  this.lamp.intensity=this.quality===1?3.2:1.4;
  this.lamp.range=this.quality===1?38:30;
  this.astronaut.setQuality(this.quality);
  this.terrain.setQuality(this.quality);this.weather.setQuality(this.quality);this.optics.setQuality(this.quality);
 }
 private resetRenderScale(){
  this.adaptive.reset();this.renderScale=this.quality;
  this.engine.setHardwareScalingLevel(this.renderScale);
 }
 private timeline(){
  this.ui.time.min=String(this.startT);this.ui.time.max=String(this.endT);
  this.ui.time.step='any';
  this.ui.time.value=String(this.t);
 }
 private observerHeight(){return this.worldElevation+this.camera.position.y-this.groundReference}
 private async refresh(force=false,heightM?:number){
  const now=performance.now();
  if(this.flight.active&&heightM!==undefined&&heightM>100000)return;
  if(!force&&(this.pending||now-this.lastEnv<500))return;
  const direction=this.camera.getDirection(Vector3.Forward());
  const initialView=this.lastQuery?null:this.observation;
  const view:OpticalView={
   heightM:heightM??initialView?.height??this.observerHeight(),
   elevationDeg:initialView?.elevation??Math.asin(Math.max(-1,Math.min(1,direction.y)))*180/Math.PI,
   azimuthDeg:initialView?.azimuth??Math.atan2(direction.x,direction.z)*180/Math.PI,
  };
  const prev=this.lastQuery;
  const orbit=this.env?.atmospheric_optics_v3?.source.display_orbit;
  const grid=this.env?.grid_source;
  const sameCell=!grid||(
   Math.min(grid.grid[0]-1,Math.floor((1+Math.sin(this.lat*Math.PI/180))*grid.grid[0]/2))
     *grid.grid[1]+Math.floor((wrapLongitudeDeg(this.lon)+180)*grid.grid[1]/360)===grid.cell_id
  );
  const rate=Math.abs(orbit?.rotation_rate_rad_s??0);
  const timeThreshold=Math.min(120,rate>0?(Math.PI/360)/rate:120);
  if(!force&&this.env&&prev&&sameCell&&orbit&&this.t<=orbit.times_s[1]
   &&Math.abs(this.t-prev.t)<timeThreshold
   &&Math.abs(this.lat-prev.lat)<.02&&Math.abs(wrapLongitudeDeg(this.lon-prev.lon))<.02
   &&Math.abs(view.heightM-prev.view.heightM)<5
   &&Math.abs(view.elevationDeg-prev.view.elevationDeg)<2
   &&Math.abs(wrapLongitudeDeg(view.azimuthDeg-prev.view.azimuthDeg))<2)return;
  const query={t:this.t,lat:this.lat,lon:this.lon,view};
  this.lastQuery=query;this.lastEnv=now;this.pending=true;
  this.envAbort?.abort();
  const abort=new AbortController();
  this.envAbort=abort;
  this.monitor.request();
  const serial=++this.serial;
  try{const e=await environmentPoint(this.id,query.t,query.lat,query.lon,query.view,abort.signal);
   if(serial!==this.serial)return;
   const optics=e.atmospheric_optics_v3;
   if(e.result_sha256!==this.sc.integrated_environment_result_sha256
    || optics?.model_id!=='atmospheric_optics_v3'
    || optics.source.result_sha256!==e.result_sha256
    || optics.source.initial_state_sha256!==this.hash
    || optics.source.t_s!==query.t)throw Error('光学来源与当前世界或请求不符');
   this.env=e;this.optics.setFrame(optics);
   get('#optics-status').textContent=optics.model_id+' · '+optics.status
    +' · t='+optics.source.t_s.toFixed(0)+' s'
    +(optics.warnings.length?' · '+optics.warnings.join(' / '):'');const style=surfaceStyle(e);this.terrain.setSurfaceStyle(style);if(!this.profile.has('weather'))this.weather.update(e,this.feet);
   this.terrain.setHaze(this.weather.heightHaze);this.details.style(style);this.exploration.surface(style);
   const temp=environmentField(e,'surface_temperature'),air=environmentField(e,'air_temperature'),pressure=environmentField(e,'surface_pressure'),humidity=environmentField(e,'relative_humidity'),east=environmentField(e,'eastward_wind'),north=environmentField(e,'northward_wind'),cloud=environmentField(e,'cloud_fraction'),rain=environmentField(e,'precipitation_rate'),w=weatherState(e);
   get('#environment').textContent='地表 '+formatField(temp)+'　空气 '+formatField(air)+'　气压 '+formatField(pressure,0)+'　湿度 '+(humidity.value===null?'不可用 ['+humidity.quality+']':(humidity.value*100).toFixed(1)+'% ['+humidity.quality+']');
   get('#weather').textContent='天气 '+w.state+'　相态 '+w.phase+'　风 '+(east.value===null||north.value===null?'不可用':Math.hypot(east.value,north.value).toFixed(1)+' m/s')+'　云 '+(cloud.value===null?'不可用':(cloud.value*100).toFixed(0)+'%')+'　降水 '+formatField(rain,6)+(w.events.length?'　事件 '+w.events.join(', '):'');
   const palette=surfacePalette(style,this.sc.environment_material_profile);
   get('#material').textContent='地表材质：'+palette.label+'　液水 '+(style.liquidWater*100).toFixed(1)+'%　冰 '+(style.ice*100).toFixed(1)+'%　熔融物质 '+(style.magma*100).toFixed(1)+'%　'+(style.uncertain?'UNCERTAIN':'组成先验/归档相态');
   get('#quality-state').textContent='模型 '+String(e.model_id??'unknown')+' · '+String(e.fidelity_mode??'quality unknown')+' · '+String(e.result_sha256??'').slice(0,12);
  }catch(error){
   if(serial!==this.serial)return;
   this.env=null;this.optics.setFrame(null);
   get('#optics-status').textContent='大气光学 UNAVAILABLE';
   get('#environment').textContent='环境不可用：'+String(error);
   get('#weather').textContent='天气 UNAVAILABLE';get('#material').textContent='地表相态 UNAVAILABLE';
   get('#quality-state').textContent='UNAVAILABLE';
  }finally{if(serial===this.serial)this.pending=false}
 }
 private updatePosition(dt:number){
  this.lat=this.motion.site.latitude;this.lon=this.motion.site.longitude;
  this.terrain.update(this.lat,this.lon,[this.camera.position.x,this.camera.position.y,this.camera.position.z]);
  const started=performance.now();
  const location=this.terrain.locate(this.lat,this.lon);
  if(location.rebased){this.cameraArm.reset();this.monitor.rebase(performance.now()-started)}
  this.worldElevation=location.elevationM;this.groundReference=location.groundY;
  const ground=this.details.support(this.motion.site,location.surfaceM);
  this.feet.set(...this.terrain.project(this.lat,this.lon,this.flight.active?
   Math.max(this.flight.height,ground+.04):ground+this.motion.feetM));
  this.astronaut.update(dt,this.motion,this.feet,this.first,this.exploration.activeScan,this.exploration.scannerOpen,this.camera.rotation.y,
   (x,z)=>this.details.groundAt(x,z),this.flight.active);
  this.astronaut.equipment.update(this.quality,this.exploration.activeScan,this.first,this.lamp.isEnabled(),this.exploration.scannerOpen);
  this.cameraArm.update(dt,this.feet,this.first,(x,z)=>this.terrain.groundAt(x,z),
    (x,z,y)=>this.exploration.blocksCamera(x,z)||this.details.blocksCamera(x,z,y));
  if(this.lamp.isEnabled()){
   this.lamp.position.set(this.feet.x,this.feet.y+1.65,this.feet.z);
   this.lamp.direction.copyFrom(this.camera.getDirection(Vector3.Forward()));
   this.lamp.direction.y-=.26;this.lamp.direction.normalize();
  }
 }
 private frame(){
  const started=performance.now(),interval=started-this.lastFrame;
  const elapsed=interval/1000;
  const dt=Math.min(.05,elapsed);this.lastFrame=started;
  if(this.playing&&!document.hidden){
   this.t=Math.min(this.endT,this.t+elapsed*Number(this.ui.speed.value));
   this.ui.time.value=String(this.t);
   if(this.t>=this.endT){this.playing=false;this.ui.play.textContent='播放'}
  }
  const axis=(positive:string,negative:string)=>Number(this.keys.has(positive))-Number(this.keys.has(negative));
  this.camera.rotation.y+=axis('ArrowRight','ArrowLeft')*dt*1.25;
  this.camera.rotation.x=Math.max(-1.35,Math.min(1.35,
   this.camera.rotation.x+axis('ArrowDown','ArrowUp')*dt*1.15));
  const wasFlying=this.flight.active;
  if(wasFlying)this.updateFlight(dt,axis);
  if(!wasFlying)this.motion.step({
   forward:axis('KeyW','KeyS'),strafe:axis('KeyD','KeyA'),yaw:this.camera.rotation.y,
   run:this.keys.has('ShiftLeft')||this.keys.has('ShiftRight'),jump:this.jumpQueued,
   travel:Number(this.ui.movementSpeed.value),
  },dt,{
   radiusM:this.sc.radius_m,gravityMps2:this.sc.gravity_m_s2,
   support:site=>this.details.support(site,this.terrain.support(site.latitude,site.longitude)),
   blocked:(site,radius,height)=>this.exploration.blocked(site,radius)||this.details.blocked(site,radius,height),
  });
  this.jumpQueued=false;
  if(this.flightGlobal){
   const submit=performance.now();
   this.scene.render();this.monitor.frame(interval,submit-started,performance.now()-submit);
   this.ui.timeText.textContent='t='+this.t.toFixed(2)+' / '+this.endT.toFixed(2)+' s';
   this.diagnostics();if(this.monitor.publish)this.metrics();
   return;
  }
  this.updatePosition(dt);
  const eyeHeight=this.observerHeight();
  const stars=this.optics.render(dt,this.t,this.lat,this.lon,eyeHeight,this.camera.position);
  this.weather.tick(dt,this.feet,this.optics.displaySky);
  this.terrain.tickMaterials(dt,this.optics.displaySky);
  if(!this.profile.has('shadows'))this.shadows.update(this.feet,this.motion.feetM,this.optics.starLights,this.quality,
   (x,z)=>this.terrain.groundAt(x,z));
  if(!this.flight.active&&!this.profile.has('devices'))this.exploration.tick(this.feet,started,this.camera.rotation.y,this.quality);
  if(!this.profile.has('rocks'))this.details.tick(this.motion.site,this.quality);
  this.lighting.update(this.quality,this.optics.starLights,this.feet,
   ()=>[...this.astronaut.root.getChildMeshes(),...this.exploration.shadowCasters]);
  void this.refresh(false,eyeHeight);
  if(this.monitor.publish){
   get('#stars').textContent=stars.join('　');
   get('#position').textContent='纬度 '+this.lat.toFixed(6)+'°　经度 '+this.lon.toFixed(6)
    +'°　海拔 '+this.worldElevation.toFixed(1)+' m　动作 '+this.motion.state;
   this.ui.timeText.textContent='t='+this.t.toFixed(2)+' / '+this.endT.toFixed(2)+' s';
  }
  const submit=performance.now();
  this.scene.render();this.monitor.frame(interval,submit-started,performance.now()-submit);
  if(this.adaptiveEnabled&&!document.hidden){
   const next=this.adaptive.sample(interval,this.quality);
   if(next!==this.renderScale){this.renderScale=next;this.engine.setHardwareScalingLevel(next)}
  }
  this.diagnostics();
  if(this.monitor.publish)this.metrics();
 }
 private holdInput(){this.keys.clear();this.jumpQueued=false;this.motion.stopHorizontal()}
 private pose():SavedPose{
  const yaw=this.camera.rotation.y;
  return {latitudeDeg:this.lat,longitudeDeg:this.lon,heightM:this.motion.feetM+2,
   camera:this.first?'first':'third',cameraDistanceM:this.cameraArm.distance,
   yaw:Math.atan2(Math.sin(yaw),Math.cos(yaw)),pitch:this.camera.rotation.x};
 }
 private applyPose(pose:SavedPose){
  this.motion.reset({latitude:pose.latitudeDeg,longitude:pose.longitudeDeg},pose.heightM-2);
  this.first=pose.camera==='first';this.cameraArm.distance=pose.cameraDistanceM;this.cameraArm.reset();
  this.camera.rotation.set(pose.pitch,pose.yaw,0);
 }
 private imported(save:GameSave){
  const p=save.player;
  this.holdInput();this.applyPose(p);this.terrain.setOrigin(p.latitudeDeg,p.longitudeDeg);
  this.t=save.archiveT;this.playing=false;this.ui.play.textContent='播放';this.ui.time.value=String(this.t);
  this.updatePosition(0);this.optics.setFrame(null);void this.refresh(true);
 }
 private reset(){this.relocate(0,0)}
 private relocate(latitude:number,longitude:number){
  const started=performance.now();
  this.exploration?.cancelScan();this.motion.reset({latitude,longitude});this.holdInput();
  this.terrain.setOrigin(latitude,longitude);this.cameraArm.reset();
  this.monitor.rebase(performance.now()-started);
  this.updatePosition(0);
  this.optics.setFrame(null);void this.refresh(true);
  this.metrics();
 }
 private save(){
  if(this.retired||this.observation||this.profile.size||this.flight.active)return;
  this.exploration?.save();
  const {latitudeDeg,longitudeDeg,heightM,camera,cameraDistanceM}=this.pose();
  try{storePlayer({schema:'p1-player-save-v1',runId:this.id,sourceHash:this.hash,
   latitudeDeg,longitudeDeg,heightM,camera,cameraDistanceM,savedAt:new Date().toISOString()})}catch{/* Storage may be disabled. */}
 }
 private diagnostics(){
  const now=performance.now();
  if(this.artDiagnostic===null||now-this.lastArtDiagnostic>=150){
   this.artDiagnostic={assets:this.assets.stats(),surface:this.terrain.surfaceStats,landscape:this.details.stats(),
    devices:this.exploration.artDiagnostics,equipment:this.astronaut.equipment.diagnostics(),
    suit:this.astronaut.diagnostics(),reference:this.reference,haze:this.weather.heightHaze};
   this.lastArtDiagnostic=now;
  }
  const viewer=this.scene.activeCamera as FreeCamera;
  window.__P1_DIAGNOSTICS__={
   runId:this.id,latitudeDeg:this.lat,longitudeDeg:this.lon,terrainMeshes:this.terrain.meshCount,
   simulationTimeS:this.t,terrainHash:this.sc.terrain_contract_sha256,observation:!!this.observation,
   uniqueTileKeys:this.terrain.meshCount,environmentHash:this.env?String(this.env.result_sha256??''):null,
   webGlVersion:this.engine.webGLVersion,firstPerson:this.first,elevationM:this.worldElevation,
   observerHeightM:this.observerHeight(),viewPitchDeg:-this.camera.rotation.x*180/Math.PI,
   fovDeg:this.camera.fov*180/Math.PI,optics:this.optics.diagnostics(),
   movement:this.motion.state,feetM:this.motion.feetM,speedMps:this.motion.speed,
   cameraDistance:this.cameraArm.resolvedDistance,scans:this.exploration.scanCount,
   markers:this.exploration.markerCount,pendingTiles:this.terrain.pendingCount,quality:this.quality,
   art:this.artDiagnostic,
   lamp:this.lamp.isEnabled(),viewYaw:this.camera.rotation.y,
   renderCamera:{frame:this.systemView?'system-render':this.flightGlobal?'planet-render':'local-ENU-metres',
    position:viewer.position.asArray(),rotation:viewer.rotation.asArray(),fovDeg:viewer.fov*180/Math.PI},
   flight:{mode:this.flight.mode,heightM:this.flight.height,clearanceM:this.flightClearance,
    speedMps:this.flight.speed,system:this.systemView,stars:this.flightVisual?.observedStars??0},
   expedition:this.exploration.diagnostics(),
  };
 }
 dispose(){
  this.lifetime.abort();this.envAbort?.abort();
  if(this.saveTimer!==null)window.clearInterval(this.saveTimer);
  if(this.availabilityTimer!==null)window.clearInterval(this.availabilityTimer);
  this.engine.stopRenderLoop();
  this.post?.dispose();this.lighting.dispose();this.astronaut.dispose();this.details?.dispose();this.exploration?.dispose();
  this.terrain?.dispose();this.assets.dispose();
  this.scene.dispose();this.engine.dispose();
 }
 private metrics(){window.__P1_METRICS__=this.monitor.snapshot(this.terrain);this.diagnostics()}

}

function observationFromUrl(url:URLSearchParams,range:[number,number]):Observation|null{
 if(url.get('mode')!=='observation')return null;
 const read=(key:string,fallback:number,min:number,max:number)=>{
  const value=url.has(key)?Number(url.get(key)):fallback;
  if(!Number.isFinite(value)||value<min||value>max)throw Error('观察参数超出范围 · '+key);
  return value;
 };
 return {
  time:read('t_s',range[0],...range),
  lat:read('latitude_deg',0,-89.9,89.9),lon:read('longitude_deg',0,-180,180),
  height:url.has('observer_height_m')?read('observer_height_m',0,-100000,100000):null,
  terrain:url.get('terrain'),result:url.get('result'),
  elevation:read('view_elevation_deg',0,-77.35,77.35),azimuth:read('view_azimuth_deg',0,-180,180),
 };
}

export async function start(root:HTMLElement){
 const ui=makeUi(root),url=new URLSearchParams(location.search);
 const enter=get<HTMLButtonElement>('#enter');
 let worlds:WorldReadiness[]=[],loading=false,entered=false,starting=false;
 const selected=()=>worlds.find(world=>world.run_id===ui.runs.value);
 function describe(){
  const world=selected();
  enter.disabled=!world?.can_enter_game||starting;
  const requested=url.get('run');
  ui.state.textContent=world?[world.state,...world.issues].join(' · '):
   requested?'指定世界不可用或已移出目录':'目录暂无世界';
  const params=new URLSearchParams({run:world?.run_id??requested??''});
  get<HTMLAnchorElement>('#game-world-detail').href='/?'+params+'#/game-worlds';
 }
 async function update(){
  if(entered||starting||loading)return;
  loading=true;
  try{
   const wanted=ui.runs.value||url.get('run');
   worlds=await listRuns();
   ui.runs.replaceChildren(...worlds.map(world=>
    new Option(world.name+' · '+world.state,world.run_id)));
   const target=worlds.find(world=>world.run_id===wanted)??
    (!wanted?worlds.find(w=>w.can_enter_game):undefined);
   if(target)ui.runs.value=target.run_id;
   else if(wanted)ui.runs.selectedIndex=-1;
   describe();
  }catch(error){ui.state.textContent='世界目录读取失败：'+String(error)}
  finally{loading=false}
 }
 enter.disabled=true;
 ui.runs.onchange=describe;
 get<HTMLButtonElement>('#refresh-worlds').onclick=()=>void update();
 addEventListener('focus',()=>void update());
 const timer=window.setInterval(()=>{
  if(!document.hidden&&worlds.some(w=>w.state==='VALIDATING'||w.state.endsWith('_QUEUED')||w.state.endsWith('_RUNNING')))
   void update();
 },7000);
 enter.onclick=async()=>{
  const world=selected();
  if(!world?.can_enter_game||!world.coverage_s||starting)return;
  starting=true;enter.disabled=true;
  ui.state.textContent='校验归档并加载近地地形…';
  let game:Game|undefined;
  try{
   const requested=url.get('run');
   if(requested===world.run_id&&((url.get('world')&&url.get('world')!==world.world_id)||
      (url.get('revision')&&url.get('revision')!==world.revision_id)))
     throw Error('链接中的世界版本已经变化，请返回管理页刷新');
   const observation=observationFromUrl(requested===world.run_id?url:new URLSearchParams(),
    world.coverage_s);
   game=new Game(world,ui,observation);await game.init();
   entered=true;window.clearInterval(timer);
   ui.chooser.hidden=true;ui.hud.hidden=false;ui.map.hidden=false;ui.crosshair.hidden=false;
   get('#settings').hidden=false;
  }catch(error){game?.dispose();enter.disabled=false;ui.state.textContent='进入失败：'+String(error)}
  finally{starting=false}
 };
 await update();
 if(url.get('enter')==='1'&&selected()?.run_id===url.get('run'))enter.click();
}
