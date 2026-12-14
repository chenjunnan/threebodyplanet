import {vacuumArchive} from './atmospheric-inventory';
import {spectralContext} from './spectral-context';
import {createGraphics,requestedBackend} from './graphics-engine';
import {PROFILE_EFFECTS,selectedProfile} from './graphics-profile';
import buildVersion from '../package.json';
import {validateManifest,validateRockPrior,type WorldManifest} from './world-contract';
import {FreeCamera} from '@babylonjs/core/Cameras/freeCamera';
import {Light} from '@babylonjs/core/Lights/light';
import {SpotLight} from '@babylonjs/core/Lights/spotLight';
import {Vector3} from '@babylonjs/core/Maths/math';
import {Scene} from '@babylonjs/core/scene';
import {bodies,environmentPoint,spectralLighting,worldReadiness,worldManifest,listRuns,scenario,trajectory,type EnvironmentPoint,type OpticalView,type Scenario,type WorldReadiness,type Body,type TrajectoryPoint} from './api';
import {environmentField,formatField,surfaceStyle,weatherState} from './environment';
import {OpticalSkyVisual} from './optics-visual';
import {length,localToEcef,normalize,sub,wrapLongitudeDeg,type Vec3} from './physics';
import {basisProject,inertialToFixedBasis,STAR_IDS, STAR_LABELS, wholePlanetAltitude, type ObservationTarget} from './observation';
import {loadPlayer,storePlayer} from './save';
import {surfacePalette} from './surface-material';
import {TerrainManager} from './terrain-manager';
import {atmosphereDiagnostics,CloudVisual} from './clouds/visual';
import {WeatherVisual} from './weather-visual';
import {Astronaut} from './astronaut';
import {ThirdPersonCamera} from './third-person-camera';
import {moveOnSurface, PlayerMotion, type Site} from './player-motion';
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
type Graphics=Awaited<ReturnType<typeof createGraphics>>;
declare const __GAME_GIT_COMMIT__:string;
declare global {
 interface Window {
  __P1_GAME_READY__?:boolean;
  __P1_METRICS__?:Metrics;
  __P239_PERFORMANCE_REPORT__?:()=>unknown;
  __P1_DIAGNOSTICS__?:{
   runId:string;latitudeDeg:number;longitudeDeg:number;terrainMeshes:number;uniqueTileKeys:number;
   simulationTimeS:number;terrainHash:string;observation:boolean;
   environmentHash:string|null;webGlVersion:number;firstPerson:boolean;elevationM:number;observerHeightM:number;viewPitchDeg:number;fovDeg:number;
   optics:ReturnType<OpticalSkyVisual['diagnostics']>;
   movement:string;feetM:number;speedMps:number;cameraDistance:number;
   scans:number;markers:number;pendingTiles:number;quality:number;lamp:boolean;viewYaw:number;playerHeading:number;
   flight?:{mode:string;heightM:number;speedMps:number;clearanceM:number;system:boolean;stars:number};
   clouds?:CloudVisual["stats"];
   orbitRendering?:FlightVisual["sampling"];
   renderCamera?:{frame:string;position:number[];rotation:number[];fovDeg:number;near:number;far:number;planetAngularDiameterDeg:number|null;originFixedM:readonly number[]};
   expedition:ReturnType<ExpeditionGame['diagnostics']>;
   art:{assets:ReturnType<AssetManager['stats']>;surface:TerrainManager['surfaceStats'];
    landscape:ReturnType<LandscapeDetails['stats']>;devices:ExpeditionGame['artDiagnostics'];equipment:ReturnType<Astronaut['equipment']['diagnostics']>;suit:ReturnType<Astronaut['diagnostics']>;reference:boolean;haze:number;groundFog:WeatherVisual['groundFog']};
  };
 }
}
function get<T extends HTMLElement>(selector:string):T{const node=document.querySelector<T>(selector);if(!node)throw Error('missing '+selector);return node}
function makeUi(root:HTMLElement):Ui{
 root.innerHTML=[
  '<canvas id="world"></canvas><section id="chooser"><h1>三体星 · 行星探索</h1>',
  '<label>世界及运行 <select id="runs"></select></label>',
  '<button id="refresh-worlds">刷新</button> <a id="game-world-detail" href="/#/game-worlds">游戏世界管理</a>',
  '<a href="/game/?mode=cloud-workshop">云系工坊</a><button id="enter">进入世界</button><p id="state"></p></section>',
  '<div id="hud" hidden><b id="name"></b> <span id="quality-state"></span>',
  '<div id="position"></div><div id="flight-status" hidden></div><a id="science-link" href="/#/game-worlds">返回游戏世界详情</a> ',
  '<a href="/game/">切换世界</a><details id="science-hud"><summary>归档环境与恒星</summary>',
  '<div id="environment"></div><div id="stars"></div><div id="optics-status"></div>',
  '<details id="render-diagnostics" hidden><summary>渲染诊断</summary>',
  '<label>云体视图 <select id="cloud-diagnostic-view"><option value="0">最终颜色</option>',
  '<option value="1">科学云量与天气图</option><option value="2">体积密度</option>',
  '<option value="3">云带高度与冰相</option><option value="4">光学厚度</option></select></label>',
  '<button id="export-performance" type="button">导出性能报告</button> ',
  '<details><summary>控制变量测试</summary><form id="performance-effects">',
  ...Object.entries(PROFILE_EFFECTS).map(([key,label])=>
   '<label><input type="checkbox" name="perf-off" value="'+key+'">关闭'+label+'</label> '),
  '<button type="submit">应用并重载观测</button></form></details>',
  '<pre id="render-diagnostic-values"></pre></details>',
  '<a id="spectrum-link" href="/#/surface" target="_blank" rel="noopener">当前观测的光谱与库存数据</a>',
  '<div id="weather"></div><div id="procedural-environment"></div><div id="material"></div></details><div id="interaction"></div><div class="timeline">',
  '<button id="play">暂停</button><input id="time" type="range"><span id="time-text"></span>',
  '<select id="speed"><option value="1">1×</option><option value="60" selected>60×</option>',
  '<option value="3600">3600×</option></select></div>',
  '<small>WASD · Shift 奔跑 · Space 跳跃 · 方向键调整视角 · 滚轮调镜头 · V 视角 · E 扫描 · N 放信标 · Tab 扫描器 · M 地图 · J 日志 · F 照明 · B 喷气飞行 · H 显隐 HUD · R 重置 · Esc 释放鼠标</small></div>',
  '<aside id="map" hidden><canvas id="map-canvas" width="300" height="160" aria-label="行星地图"></canvas>',
  '<div>点标记导航 · 点空白处传送 · Shift＋点击强制传送</div></aside>',
  '<aside id="settings" hidden><label>画质 <select id="graphics-quality"><option value="0.85">超高</option><option value="1">高</option>',
  '<option value="1.5" selected>中</option><option value="2">低</option></select></label> ',
  '<label><input id="adaptive-resolution" type="checkbox"> 自适应分辨率</label> ',
  '<a id="restart-performance">性能诊断</a> ',
  '<label>渲染后端 <select id="graphics-backend"><option value="webgl">WebGL2</option>',
  '<option value="webgpu">WebGPU</option><option value="auto">Auto</option></select></label> ',
  '<small id="graphics-backend-state"></small> ',
  '<label>手持外观 <select id="hand-art"><option value="scanner">扫描仪</option>',
  '<option value="lamp">照明设备</option><option value="none">空手</option></select></label>',
  '<label>移动速度 <select id="movement-speed"><option value="1" selected>1×</option>',
  '<option value="10">10×</option><option value="100">100×</option>',
  '<option value="1000">勘察 1000×</option></select></label>',
  '<label>飞行速度 <select id="flight-speed">'+FLIGHT_SPEEDS.map((v,i)=>
    '<option value="'+i+'"'+(i===1?' selected':'')+'>'+v+' m/s'+(i>=6?'（观察辅助）':'')+'</option>'
   ).join('')+'</select></label></aside>',
  '<aside id="world-retired" role="status" hidden>当前世界已移出游戏目录。<a href="/#/game-worlds">返回游戏世界管理</a></aside>',
  '<aside id="orbit" hidden><details id="orbit-panel"><summary>轨道观察</summary>',
  '<div class="orbit-actions"><button id="orbit-low">低轨参考</button><button id="orbit-sync">二体同步参考</button>',
  '<button id="orbit-whole">行星全貌</button><button id="orbit-system">系统总览</button></div>',
  '<label>目标 <select id="orbit-target"><option value="">自由观察</option><option value="planet-1">行星</option>',
  ...STAR_IDS.map((id,i)=>'<option value="'+id+'">'+STAR_LABELS[i]+'</option>'),
  '</select></label><label>缩放 <input id="orbit-zoom" type="range" min=".55" max="3" step=".01" value="1"></label>',
  '<label>轨道摄影 <select id="orbit-photo"><option value="0">关闭</option><option value="1">原生</option>',
  '<option value="1.5">1.5×</option><option value="2">2×</option></select></label>',
  '<label>轨道地表 <select id="orbit-quality"><option value="0">跟随游戏</option><option value="1">高</option>',
  '<option value="0.85">超高</option></select></label>',
  '<label>倾角 <input id="orbit-tilt" type="range" min="0" max="70" value="0"></label>',
  '<label><input id="orbit-auto" type="checkbox"> 环绕</label><label>环绕速度 <input id="orbit-rate" type="range" min=".5" max="12" step=".5" value="3"></label>',
  '<label><input id="orbit-names" type="checkbox" checked> 恒星标记</label>',
  '<label><input id="orbit-scale" type="checkbox"> 放大导航标记</label>',
  '<div class="orbit-actions"><button id="orbit-return">返回起飞点</button><button id="orbit-land">就地降落</button></div>',
  '<div id="orbit-star-data" hidden></div></details></aside>',
  '<div id="orbit-markers" hidden>',
  ...STAR_IDS.map((id,i)=>'<button id="marker-'+id+'" hidden>'+STAR_LABELS[i]+'</button>'),
  '</div><div id="crosshair" hidden>＋</div>',
 ].join('');
 return{canvas:get('#world'),chooser:get('#chooser'),runs:get('#runs'),state:get('#state'),hud:get('#hud'),map:get('#map'),crosshair:get('#crosshair'),time:get('#time'),timeText:get('#time-text'),play:get('#play'),speed:get('#speed'),movementSpeed:get('#movement-speed'),quality:get('#graphics-quality')};
}

interface Observation {
 time:number;lat:number;lon:number;height:number|null;terrain:string|null;result:string|null;
 elevation:number;azimuth:number;
}
class Game{
 private engine:Graphics['engine'];private scene:Scene;private camera:FreeCamera;
 private astronaut:Astronaut;private cameraArm:ThirdPersonCamera;private readonly motion=new PlayerMotion();
 private lamp:SpotLight;private assets:AssetManager;
 private readonly flight=new Flight();
 private flightVisual:FlightVisual|null=null;
 private jetpack:JetpackVisual|null=null;
 private track:TrajectoryPoint[]=[];
 private starBodies:Body[]=[];
 private tracking=false;
 private systemView=false;
 private orbitTarget:ObservationTarget|null=null;
 private orbitPhoto=0;
 private orbitQuality=0;
 private orbitZoom=1;
 private orbitTilt=0;
 private orbitRate=3;
 private orbitAuto=false;
 private navigationScale=false;
 private navigationNames=true;
 private lastNavigation=0;
 private flightNotice='';
 private flightClearance=0;
 private flightGlobal=false;
 private flightLaunchSite:Site|null=null;
 private flightUsedAssist=false;
 private details!:LandscapeDetails;
 private readonly lighting=new CloseLighting();
 private readonly artOptions=new URLSearchParams(location.search);
 private readonly reference=this.artOptions.get('mode')==='optics-reference';
 private readonly disabledEffects=selectedProfile(this.artOptions);
 private readonly detailedMetrics=this.artOptions.get('diagnostics')==='1';
 private graphics:Graphics['capabilities'];
 private readonly profile=new Set((this.artOptions.get('profile')??'').split(',').filter(Boolean));
 private post:DefaultRenderingPipeline|null=null;
 private clouds:CloudVisual|null=null;
 private cloudQuery='';
 private cloudUpdatedAt=-Infinity;
 private cloudAbort:AbortController|null=null;
 private artDiagnostic:NonNullable<Window['__P1_DIAGNOSTICS__']>['art']|null=null;
 private lastArtDiagnostic=-Infinity;
 private shadows:ShadowProxies;private exploration!:ExpeditionGame;private monitor:PerformanceMonitor;
 private readonly feet=Vector3.Zero();private jumpQueued=false;private quality=1.5;
 private readonly adaptive=new AdaptiveResolution();
 private renderScale=1.5;private adaptiveEnabled=false;
 private envAbort:AbortController|null=null;private saveTimer:number|null=null;private availabilityTimer:number|null=null;
 private spectralAbort:AbortController|null=null;
 private spectralQuery:{t:number;lat:number;lon:number;height:number;sent:number}|null=null;
 private spectralRetryAfter=0;
 private retired=false;private checkingAvailability=false;
 private readonly lifetime=new AbortController();
 private terrain!:TerrainManager;private weather!:WeatherVisual;private sc!:Scenario;
 private optics:OpticalSkyVisual;private hash='';
 private manifest!:WorldManifest;
 private t=0;private startT=0;private endT=0;private lat=0;private lon=0;
 private first=false;private playing=true;private hudVisible=true;private keys=new Set<string>();
 private env:EnvironmentPoint|null=null;private lastEnv=-Infinity;private serial=0;private pending=false;
 private lastQuery:{t:number;lat:number;lon:number;view:OpticalView}|null=null;
 private lastFrame=performance.now();
 private groundReference=0;
 private worldElevation=0;
 constructor(private readonly world:WorldReadiness,private ui:Ui,
   private readonly observation:Observation|null,graphics:Graphics){

  this.engine=graphics.engine;this.graphics=graphics.capabilities;ui.canvas=graphics.canvas;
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
  this.monitor=new PerformanceMonitor(this.scene,ui.canvas,this.detailedMetrics);
  this.optics=new OpticalSkyVisual(this.scene,this.reference||this.profile.has('sky'));this.controls();
  this.engine.onContextLostObservable.add(()=>{
   get('#graphics-backend-state').textContent=this.engine.isWebGPU?'WEBGPU_DEVICE_LOST':'WEBGL_CONTEXT_LOST';
   if(!this.engine.isWebGPU)return;
   const fallback=new URL(location.href);
   fallback.searchParams.set('backend','webgl');
   fallback.searchParams.set('run',this.id);fallback.searchParams.set('enter','1');
   fallback.searchParams.set('recovered','WEBGPU_DEVICE_LOST');
   location.replace(fallback.href);
  });
 }
 get id(){return this.world.run_id}
 private get planetDetailQuality(){
  return this.disabledEffects.has('planet-high-detail')?2:this.orbitQuality||this.quality;
 }
 async init(){
  const [meta,track,manifest]=await Promise.all([
   bodies(this.id),trajectory(this.id),worldManifest(this.id,this.lifetime.signal),
  ]);
  this.manifest=validateManifest(manifest,this.world);
  const range=this.manifest.scientific_time_range;
  const coverage=[range.start_s,range.end_s] as const;
  if(!track.samples.length)throw Error('缺少可玩科学归档');
  this.hash=meta.initial_state_sha256;this.starBodies=meta.bodies;
  this.startT=Math.max(coverage[0],track.range_start_s);
  this.endT=Math.min(coverage[1],track.range_end_s);
  if(this.startT>=this.endT)throw Error('M5A 与环境归档没有共同时间覆盖');
  this.t=this.observation?.time??this.startT;
  if(this.t<this.startT||this.t>this.endT)throw Error('观察时间超出已验证归档');
  this.sc=await scenario(this.id,this.t);
  await validateRockPrior(this.manifest,this.sc.rock_distribution_prior);
  if(this.world.initial_state_sha256!==this.hash||
     this.world.terrain_contract_sha256!==this.sc.terrain_contract_sha256||
     this.world.environment_result_sha256!==this.sc.integrated_environment_result_sha256||
     (this.observation?.terrain&&this.observation.terrain!==this.sc.terrain_contract_sha256)||
     (this.observation?.result&&this.observation.result!==this.sc.integrated_environment_result_sha256)){
    throw Error('世界来源已变化。请刷新世界目录后重新进入');
  }
  this.optics.setVacuum(vacuumArchive(this.sc));
  const saved=this.observation?null:loadPlayer(this.id,this.hash);
  this.terrain=new TerrainManager(this.scene,this.assets,this.sc,saved?.latitudeDeg??0,saved?.longitudeDeg??0,
   !this.profile.has('surface'),!this.profile.has('ground-normal'));
  this.terrain.setOceanEffects(!this.disabledEffects.has('ocean-geometry'),
   !this.disabledEffects.has('ocean-reflection'));
  this.weather=new WeatherVisual(this.scene,this.reference||this.profile.has('haze')||this.disabledEffects.has('atmosphere'));
  if(this.sc.terrain_model.geology_profile&&!vacuumArchive(this.sc)&&this.sc.pressure_pa>0
     &&!this.reference&&!this.profile.has('weather')){
   const target=this.artOptions.get('cloud-target')==='1'?
    (await import('./clouds/volume-target')).CloudVolumeTarget:undefined;
   this.clouds=new CloudVisual(this.scene,this.sc.radius_m,this.sc.parameters.seed,
    this.artOptions.get('compute')!=='0',target,this.artOptions.get('cloud-history')==='1');
   this.clouds.setVolumeVisible(!this.disabledEffects.has('cloud-volume'));
   this.clouds.setSelfShadow(!this.disabledEffects.has('cloud-self-shadow'));
  }
  if(this.profile.has('character'))this.astronaut.root.setEnabled(false);
  this.exploration=new ExpeditionGame(this.scene,this.assets,this.terrain,this.sc,{runId:this.id,worldId:this.sc.world_id,
   sourceHash:this.hash,environmentHash:this.sc.integrated_environment_result_sha256,seed:this.sc.parameters.seed,
   archiveRange:[this.startT,this.endT]},saved,get('#map-canvas'),get('#interaction'),get('#app'),this.lifetime.signal,{
    site:()=>this.motion.site,heading:()=>this.motion.heading,pose:()=>this.pose(),archiveTime:()=>this.t,apply:save=>this.imported(save),
    teleport:site=>{this.relocate(site.latitude,site.longitude);this.save()},holdInput:()=>this.holdInput(),
   },!!this.observation||this.profile.size>0||this.disabledEffects.size>0);
  const regions=this.exploration.campaign.fixed.map(p=>p.site);
  this.details=new LandscapeDetails(this.scene,this.assets,this.terrain,this.sc,
   [{latitude:0,longitude:0},...regions.slice(0,-1),regions[0]!,regions.at(-1)!,regions[0]!]);
  if(!this.reference&&!this.disabledEffects.has('post-processing')&&this.artOptions.get('post')==='1'){
   const {cinematicPass}=await import('./art/post');this.post=cinematicPass(this.scene,this.camera);
  }
  const pose=this.observation?{
   ...this.exploration.pose,latitudeDeg:this.observation.lat,longitudeDeg:this.observation.lon,
   yaw:this.observation.azimuth*Math.PI/180,heading:this.observation.azimuth*Math.PI/180,pitch:-this.observation.elevation*Math.PI/180,
  }:!saved&&!this.exploration.restored&&this.sc.terrain_statistics?.landing_site?{
   ...this.exploration.pose,latitudeDeg:this.sc.terrain_statistics.landing_site.latitude,
   longitudeDeg:this.sc.terrain_statistics.landing_site.longitude,
  }:this.exploration.pose;
  if(this.observation||this.reference){this.playing=false;this.ui.play.textContent='播放'}
  this.lat=pose.latitudeDeg;this.lon=pose.longitudeDeg;this.applyPose(pose);
  if(this.exploration.restored){this.t=this.exploration.restored.archiveT;this.playing=false;this.ui.play.textContent='播放'}
  this.terrain.setOrigin(this.lat,this.lon);
  this.setQuality();this.timeline();this.updatePosition(0);
  get('#name').textContent=this.world.name+' · '+this.id+(this.observation?' · 科学观察':'');
  await Promise.all([this.refresh(true),this.terrain.prepare(this.lat,this.lon)]);
  this.lastFrame=performance.now();
  const backend=get<HTMLSelectElement>('#graphics-backend');
  backend.value=this.graphics.backendRequested;
  const backendState=get('#graphics-backend-state');
  backendState.textContent=this.graphics.backendActive+
   (this.graphics.fallbackReason?' · '+this.graphics.fallbackReason:'');
  const backendUrl=(requested:string)=>{
   const target=new URL(location.href);
   target.searchParams.set('backend',requested);
   target.searchParams.delete('recovered');
   target.searchParams.set('run',this.id);
   target.searchParams.set('enter','1');
   return target;
  };
  backend.addEventListener('change',()=>{
   this.save();location.href=backendUrl(backend.value).href;
  },{signal:this.lifetime.signal});
  this.engine.onContextRestoredObservable.add(()=>{
   backendState.textContent=this.graphics.backendActive;
  });
  this.monitor.markReady();
  const perfLink=get<HTMLAnchorElement>('#restart-performance');
  const perfUrl=new URL(location.href);
  perfUrl.searchParams.set('diagnostics','1');perfUrl.searchParams.set('run',this.id);
  perfUrl.searchParams.set('enter','1');perfLink.href=perfUrl.href;
  if(this.detailedMetrics)perfLink.href='#render-diagnostics';
  perfLink.addEventListener('click',()=>{
   if(!this.detailedMetrics)return;
   get<HTMLDetailsElement>('#science-hud').open=true;
   get<HTMLDetailsElement>('#render-diagnostics').open=true;
  },{signal:this.lifetime.signal});
  if(this.detailedMetrics){
   window.__P239_PERFORMANCE_REPORT__=()=>this.performanceReport();
   get('#export-performance').addEventListener('click',()=>this.downloadPerformance(),{signal:this.lifetime.signal});
   const form=get<HTMLFormElement>('#performance-effects');
   for(const input of form.querySelectorAll<HTMLInputElement>('input')){
    input.checked=this.artOptions.getAll('perf-off').includes(input.value);
   }
   form.addEventListener('submit',event=>{
    event.preventDefault();
    const params=new URLSearchParams(this.artOptions);
    params.delete('perf-off');
    for(const value of new FormData(form).getAll('perf-off'))params.append('perf-off',String(value));
    params.set('run',this.id);params.set('enter','1');
    if(!this.observation){
     params.set('mode','observation');params.set('t_s',String(this.t));
     params.set('latitude_deg',String(this.lat));params.set('longitude_deg',String(this.lon));
     params.set('view_elevation_deg',String(-this.camera.rotation.x*180/Math.PI));
     params.set('view_azimuth_deg',String(((this.camera.rotation.y*180/Math.PI+180)%360+360)%360-180));
    }
    location.search=params.toString();
   },{signal:this.lifetime.signal});
  }
  this.engine.runRenderLoop(()=>this.frame());
  this.saveTimer=window.setInterval(()=>this.save(),5000);
  this.availabilityTimer=window.setInterval(()=>void this.checkAvailability(),7000);
  addEventListener('focus',()=>void this.checkAvailability(),{signal:this.lifetime.signal});
  document.addEventListener('visibilitychange',()=>{
   this.lastFrame=performance.now();this.holdInput();
  },{signal:this.lifetime.signal});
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
  get<HTMLAnchorElement>('#spectrum-link').onclick=()=>{
   const params=new URLSearchParams({t_s:String(this.t),latitude_deg:String(this.lat),
    longitude_deg:String(this.lon),height_m:String(this.observerHeight()),
    elevation_deg:String(-this.camera.rotation.x*180/Math.PI),
    azimuth_deg:String(Math.atan2(Math.sin(this.camera.rotation.y),Math.cos(this.camera.rotation.y))*180/Math.PI)});
   get<HTMLAnchorElement>('#spectrum-link').href='/api/v1/environment/'+encodeURIComponent(this.id)+'/spectrum?'+params;
  };
  if(this.artOptions.get('diagnostics')==='1'){
   get('#render-diagnostics').hidden=false;
   const menu=get<HTMLSelectElement>('#cloud-diagnostic-view');
   menu.onchange=()=>this.clouds?.setDebugView(Number(menu.value));
   const initial=this.artOptions.get('cloud-view');
   if(initial&&[...menu.options].some(option=>option.value===initial)){
    menu.value=initial;this.clouds?.setDebugView(Number(initial));
   }
  }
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
    if(e.code==='KeyU'){this.toggleSystem();return}
    if(/^Digit[1-4]$/.test(e.code)&&this.flightGlobal){
     this.selectOrbitTarget(e.code==='Digit1'?'planet-1':STAR_IDS[Number(e.code.at(-1))-2]!);return;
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
    this.exploration?.show(this.hudVisible&&!this.flight.active);
   }
   if(e.code==='Space'){e.preventDefault();if(!e.repeat)this.jumpQueued=true}
   if(!e.repeat&&e.code==='KeyE')this.exploration?.interact();
   if(!e.repeat&&e.code==='KeyN')this.exploration?.place(this.motion.site,this.motion.heading);
   if(!e.repeat && e.code==='KeyR')this.reset();
  },life);
  addEventListener('blur',()=>{this.holdInput();this.exploration?.cancelScan()},life);
  addEventListener('keyup',e=>this.keys.delete(e.code),life);this.ui.canvas.onclick=()=>{if(!this.exploration?.opened)void this.ui.canvas.requestPointerLock()};
  addEventListener('mousemove',e=>{if(document.pointerLockElement!==this.ui.canvas)return;this.camera.rotation.y+=e.movementX*.002;this.camera.rotation.x=Math.max(-1.35,Math.min(1.35,this.camera.rotation.x+e.movementY*.002))},life);
  this.ui.canvas.addEventListener('wheel',event=>{
   event.preventDefault();
   if(this.flightGlobal)this.setOrbitZoom(this.orbitZoom*Math.exp(-event.deltaY*.0015));
   else this.cameraArm.zoom(event.deltaY);
  },{...life,passive:false});
  addEventListener('resize',()=>this.engine.resize(),life);
  document.addEventListener('visibilitychange',()=>{this.lastFrame=performance.now()},life);
  this.ui.play.onclick=()=>{this.playing=!this.playing;this.ui.play.textContent=this.playing?'暂停':'播放'};
  this.ui.time.oninput=()=>{this.resetSpectral();this.t=Number(this.ui.time.value);this.playing=false;this.ui.play.textContent='播放';this.optics.setFrame(null);void this.refresh(true)};
  this.ui.quality.onchange=()=>this.setQuality();
  const adaptive=get<HTMLInputElement>('#adaptive-resolution');
  adaptive.onchange=()=>{this.adaptiveEnabled=adaptive.checked;this.resetRenderScale()};
  const hand=get<HTMLSelectElement>('#hand-art');
  hand.onchange=()=>this.astronaut.equipment.select(hand.value);
  const flightSpeed=get<HTMLSelectElement>('#flight-speed');
  flightSpeed.onchange=()=>{this.flight.speedIndex=Number(flightSpeed.value)};
  get('#orbit-low').onclick=()=>this.manualOrbit(false);
  get('#orbit-sync').onclick=()=>this.orbitAssist();
  get('#orbit-whole').onclick=()=>this.manualOrbit(true);
  get('#orbit-system').onclick=()=>this.toggleSystem();
  get('#orbit-return').onclick=()=>this.returnFromFlight(true);
  get('#orbit-land').onclick=()=>this.returnFromFlight(false);
  const orbitQuality=get<HTMLSelectElement>('#orbit-quality');
  orbitQuality.onchange=()=>{
   this.orbitQuality=Number(orbitQuality.value);this.flightVisual?.prepare(this.planetDetailQuality);
   orbitQuality.blur();
  };
  const photo=get<HTMLSelectElement>('#orbit-photo');
  photo.onchange=()=>{this.orbitPhoto=Number(photo.value);photo.blur()};
  const target=get<HTMLSelectElement>('#orbit-target');
  target.onchange=()=>this.selectOrbitTarget((target.value||null) as ObservationTarget|null);
  for(const id of STAR_IDS)get('#marker-'+id).onclick=()=>this.selectOrbitTarget(id);
  const zoom=get<HTMLInputElement>('#orbit-zoom'),tilt=get<HTMLInputElement>('#orbit-tilt');
  zoom.oninput=()=>this.setOrbitZoom(Number(zoom.value));
  tilt.oninput=()=>{this.orbitTilt=Number(tilt.value)*Math.PI/180};
  const rate=get<HTMLInputElement>('#orbit-rate'),auto=get<HTMLInputElement>('#orbit-auto');
  rate.oninput=()=>{this.orbitRate=Number(rate.value)};
  auto.onchange=()=>{this.orbitAuto=auto.checked;if(this.orbitAuto)this.selectOrbitTarget('planet-1')};
  const scale=get<HTMLInputElement>('#orbit-scale'),names=get<HTMLInputElement>('#orbit-names');
  scale.onchange=()=>{this.navigationScale=scale.checked};
  names.onchange=()=>{this.navigationNames=names.checked};
 }
 private launchFlight(){
  this.exploration.cancelScan();this.exploration.show(false);
  get('#app').classList.add('in-flight');
  this.flightNotice='';this.jumpQueued=false;
  const site=this.motion.site;
  this.flightLaunchSite=site;this.flightUsedAssist=false;
  this.flight.begin(site,this.flightSurface(site)+Math.max(.25,this.motion.feetM));
  this.jetpack??=new JetpackVisual(this.scene,this.astronaut.root,this.assets);
  this.jetpack.setQuality(this.quality);
  this.flightVisual??=new FlightVisual(this.scene,this.camera,this.sc,this.starBodies);
  this.flightVisual.prepare(this.planetDetailQuality);
  this.cameraArm.reset();
  if(!this.tracking&&!this.track.length){
   this.tracking=true;
   void trajectory(this.id,2000).then(track=>{this.track=track.samples})
    .catch(()=>{this.flightNotice='系统轨迹不可用'}).finally(()=>{this.tracking=false});
  }
 }
 private returnFromFlight(previous=this.flightUsedAssist){
  this.systemView=false;this.selectOrbitTarget(null);this.stopAutoOrbit();this.setOrbitZoom(1);
  this.flight.land(previous?this.flightLaunchSite:null);
 }
 private setOrbitZoom(factor:number){
  this.orbitZoom=Math.min(3,Math.max(.55,factor));
  get<HTMLInputElement>('#orbit-zoom').value=String(this.orbitZoom);
 }
 private selectOrbitTarget(target:ObservationTarget|null){
  this.orbitTarget=target;get<HTMLSelectElement>('#orbit-target').value=target??'';
 }
 private stopAutoOrbit(){
  this.orbitAuto=false;get<HTMLInputElement>('#orbit-auto').checked=false;
 }
 private toggleSystem(){
  if(!this.flightGlobal||!this.track.length){
   this.flightNotice='进入高空并载入归档后可查看系统';return;
  }
  this.systemView=!this.systemView;this.flightUsedAssist=true;
  this.selectOrbitTarget(null);this.setOrbitZoom(1);this.stopAutoOrbit();
 }
 private manualOrbit(whole:boolean){
  if(this.flight.mode==='Landing')return;
  const r=this.sc.radius_m,bound=this.sc.parameters.relief_m*1.25,thisAspect=this.engine.getAspectRatio(this.camera);
  const desired=whole?wholePlanetAltitude(r,bound,1.05,thisAspect):Math.max(r*.035,this.atmosphereHeight(),bound)+500;
  this.enterOrbit(Math.min(desired,this.flightCeiling()*.95),whole?'人工行星全貌观察':'人工低轨高度观察');
 }
 private enterOrbit(height:number,text:string){
  this.flightUsedAssist=true;this.flightNotice=text;this.systemView=false;
  this.selectOrbitTarget('planet-1');this.setOrbitZoom(1);this.flight.orbit(height);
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
  const positions=interpolateSystem(this.track,this.t),planet=positions?.['planet-1'];
  const planetMass=this.starBodies.find(x=>x.id==='planet-1')?.mass_kg;
  const external=this.starBodies.filter(star=>star.kind==='STAR').map(star=>
   planet&&positions?.[star.id]?star.mass_kg/length(sub(positions[star.id]!,planet))**3:null);
  const hill=planetMass&&external.length===3&&external.every(value=>value!==null&&value>0)?
   Math.cbrt(planetMass/(3*external.reduce<number>((sum,value)=>sum+(value??0),0))):null;
  const safe=wholePlanetAltitude(r,parameters.relief_m*1.25,1.05,this.engine.getAspectRatio(this.camera));
  const accepted=result.radius!==null&&result.ratio!==null&&result.ratio<=.01
    &&result.radius>r+Math.max(atmosphere,parameters.relief_m)&&result.radius-r<this.flightCeiling()*.95
    &&hill!==null&&result.radius<hill*.5;
  const notice=accepted?result.status+' · 参考速率 '+Math.round(result.speed!)+' m/s':
   (result.radius!==null&&result.ratio!==null&&result.ratio<=.01&&hill!==null&&result.radius>=hill*.5?
    '超出局部引力筛查范围':result.status)+' · 人工高空观察辅助';
  this.enterOrbit(accepted?result.radius!-r:Math.min(this.flightCeiling()*.95,safe),notice);
 }
 private atmosphereHeight(){
  const scaleHeight=this.sc.atmospheric_optics?.scale_height_m;
  return !vacuumArchive(this.sc)&&this.sc.pressure_pa>0&&scaleHeight?Math.min(this.sc.radius_m*.1,scaleHeight*Math.log(1000)):0;
 }
 private updateFlight(dt:number,axis:(a:string,b:string)=>number){
  const yaw=this.camera.rotation.y,f=axis('KeyW','KeyS'),s=axis('KeyD','KeyA');
  const previous=this.flightGlobal;
  if(this.flight.speedIndex>=6)this.flightUsedAssist=true;
  this.flight.step({east:Math.sin(yaw)*f+Math.cos(yaw)*s,
   north:Math.cos(yaw)*f-Math.sin(yaw)*s,
   up:Number(this.keys.has('Space'))-Number(this.keys.has('ControlLeft')||this.keys.has('ControlRight')),
   boost:this.keys.has('ShiftLeft')||this.keys.has('ShiftRight'),brake:this.keys.has('KeyX'),
  },dt,{radius:this.sc.radius_m,surface:site=>this.flightSurface(site),ready:this.terrain.pendingCount===0&&this.details.ready,ceiling:this.flightCeiling()},
  this.atmosphereHeight(),this.sc.parameters.relief_m,this.sc.sea_level_m);
  if(this.orbitAuto&&this.flight.mode==='OrbitAssist'){
   const radius=this.sc.radius_m+this.flight.height;
   const lat=this.flight.site.latitude*Math.PI/180;
   this.flight.site=moveOnSurface(this.flight.site,radius*Math.max(.1,Math.cos(lat))*this.orbitRate*Math.PI/180*dt,0,radius);
  }
  this.motion.site=this.flight.site;
  this.flightClearance=Math.max(0,this.flight.height-this.flightSurface(this.flight.site));
  const threshold=Math.max(this.sc.radius_m*.013,this.sc.parameters.relief_m*.9);
  this.flightGlobal=!!this.flightVisual?.ready&&this.flight.active&&this.flightClearance>threshold*(previous ? .78 : 1);
  if(previous&&!this.flightGlobal){this.flightVisual?.local();this.systemView=false;this.cameraArm.reset();this.ui.crosshair.hidden=!this.hudVisible}
  if(!this.flight.active){
   this.motion.reset(this.flight.site);this.stopAutoOrbit();
   get('#app').classList.remove('in-flight');this.exploration.show(this.hudVisible);
  }
  get('#orbit').hidden=!this.hudVisible||!this.flight.active;
  const status=get('#flight-status');
  status.hidden=!this.flight.active;
  if(this.flight.active){
   const layer=this.systemView?(this.navigationScale?'系统观察 · 标记放大':'系统观察 · 真实相对尺度'):this.flightGlobal?'行星固定 · 大气显示近似':'行星固定';
   status.textContent=this.flight.mode+' · 海拔 '+Math.round(this.flight.height)+' m · 净空 '
    +Math.round(this.flightClearance)+' m · 速度 '+Math.round(this.flight.speed)+' m/s · '
    +layer+' · 档位 '+FLIGHT_SPEEDS[this.flight.speedIndex]+' m/s'
    +(this.flight.assisted||this.flight.mode==='Landing'?' · 开发观察辅助':'')+' · '+this.flightNotice
    +' · Space/Ctrl 升降 · [ / ] 调速 · X 制动 · O 参考 · U 系统 · L 返回';
  }
  this.jetpack?.update(this.flight.active,this.flight.active&&this.flight.speed>.4,this.flightClearance>this.atmosphereHeight(),this.flight.speed);
  if(this.flightGlobal){
   const p=this.sc.parameters;
   this.flightVisual!.configureAA(this.planetDetailQuality,this.orbitPhoto?this.orbitPhoto*Math.max(1,this.renderScale):0);
   this.flightVisual!.render(this.flight.site,this.flight.height,this.t,this.track,
    {system:this.systemView,navigationScale:this.navigationScale,target:this.orbitTarget,
     zoom:this.orbitZoom,tilt:this.orbitTilt,dt},
    p.rotation_axis??[0,0,1],p.rotation_rate_rad_s??0,p.longitude_phase_rad);
   this.lat=this.flight.site.latitude;this.lon=this.flight.site.longitude;
   this.worldElevation=this.flight.height;
  }
  this.updateStarNavigation();
 }
 private updateStarNavigation(){
  const markers=get('#orbit-markers');
  markers.hidden=!this.hudVisible||!this.flightGlobal||!this.navigationNames;
  const details=get('#orbit-star-data');
  const stars=this.flightGlobal?this.flightVisual!.navigation:[];
  const selected=stars.find(star=>star.body.id===this.orbitTarget);
  details.hidden=!selected;
  const dominant=stars.filter(star=>!star.blocked).reduce((most,star)=>Math.max(most,star.flux),0);
  const now=performance.now(),refresh=now-this.lastNavigation>=160;
  if(refresh)this.lastNavigation=now;
  STAR_IDS.forEach((id,index)=>{
   const marker=get<HTMLButtonElement>('#marker-'+id),star=stars.find(entry=>entry.body.id===id);
   marker.hidden=!star;
   if(!star)return;
   marker.style.left=(50+star.screen.x*50)+'%';
   marker.style.top=(50-star.screen.y*50-(star.screen.outside?0:4))+'%';
   if(refresh){
    const state=star.blocked?' · 行星遮挡':star===selected?' · 锁定':star.flux===dominant?' · 主导照明':'';
    const arrows=['→','↘','↓','↙','←','↖','↑','↗'];
    const direction=(Math.round(Math.atan2(-star.screen.y,star.screen.x)/(Math.PI/4))+8)%8;
    marker.textContent=(star.screen.outside?arrows[direction]+' ':'')+STAR_LABELS[index]+state;
    marker.title='距离 '+star.distance.toExponential(3)+' m · 方位 '+star.azimuth.toFixed(1)+'° · 仰角 '+star.elevation.toFixed(1)+'°';
    marker.setAttribute('aria-pressed',String(star===selected));
   }
  });
  if(selected&&refresh){
   const body=selected.body,lum=body.luminosity_w;
   const temperature=lum&&body.radius_m>0?(lum/(4*Math.PI*body.radius_m**2*5.670374419e-8))**.25:null;
   details.textContent=STAR_LABELS[STAR_IDS.findIndex(id=>id===body.id)]+' · '+body.id
    +' · 质量 '+body.mass_kg.toExponential(3)+' kg · 半径 '+body.radius_m.toExponential(3)+' m'
    +' · 光度 '+(lum===null?'不可用':lum.toExponential(3)+' W')
    +' · 有效温度 '+(temperature===null?'不可用':Math.round(temperature)+' K（推导）')
    +' · 距行星 '+selected.planetDistance.toExponential(3)+' m · 距观察者 '+selected.distance.toExponential(3)+' m'
    +' · 相对行星速度 '+(selected.relativeSpeed===null?'不可用':selected.relativeSpeed.toFixed(1)+' m/s（归档插值）')
    +' · 视线辐照 '+(selected.blocked?'遮挡':selected.flux.toPrecision(3)+' W/m²')
    +' · GM/d³ '+(6.67430e-11*body.mass_kg/selected.planetDistance**3).toExponential(3)+' s⁻²';
  }
 }
 private setQuality(){
  this.quality=Number(this.ui.quality.value);
  this.resetRenderScale();
  this.lamp.intensity=this.quality<=1?3.2:1.4;
  this.lamp.range=this.quality<=1?38:30;
  this.astronaut.setQuality(this.quality);
  this.terrain.setQuality(this.quality);this.weather.setQuality(this.quality);this.optics.setQuality(this.quality);
  this.flightVisual?.prepare(this.planetDetailQuality);this.jetpack?.setQuality(this.quality);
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
 private observerHeight(){
  if(this.flightGlobal)return this.flight.height;
  return this.worldElevation+this.camera.position.y-this.groundReference;
 }
 private resetSpectral(reason='PENDING'){
  this.spectralAbort?.abort();this.spectralAbort=null;
  this.spectralQuery=null;this.spectralRetryAfter=0;
  this.optics.setSpectral(null,reason);
 }
 private async refreshSpectral(height:number){
  if(this.reference||this.profile.has('sky')||this.retired||
   this.disabledEffects.has('spectral-sky')||this.disabledEffects.has('atmosphere')||
   (this.disabledEffects.has('science-requests')&&this.spectralQuery))return;
  if(this.playing&&Number(this.ui.speed.value)>60){
   if(this.spectralQuery||this.optics.fallbackReason!=='V4_FAST_PLAYBACK')this.resetSpectral('V4_FAST_PLAYBACK');
   return;
  }
  const caps=this.engine.getCaps();
  if(!caps.textureFloat||!caps.textureFloatLinearFiltering){
   this.optics.setSpectral(null,'FLOAT_LINEAR_TEXTURE_UNAVAILABLE');return;
  }
  const old=this.spectralQuery,now=performance.now();
  if(this.spectralAbort||now<this.spectralRetryAfter)return;
  const {t,lat,lon}=this;
  if(old&&(now-old.sent<650||Math.abs(t-old.t)<24&&Math.abs(lat-old.lat)<.01&&
   Math.abs(wrapLongitudeDeg(lon-old.lon))<.01&&Math.abs(height-old.height)<Math.max(22,Math.abs(height)*.02)))return;
  this.spectralQuery={t,lat,lon,height,sent:now};
  const abort=new AbortController();this.spectralAbort=abort;
  try{
   const {source,optics}=await spectralLighting(this.id,t,lat,lon,height,abort.signal);
   if(abort.signal.aborted)return;
   if(source.run_id!==this.id||source.initial_sha256!==this.hash||
     source.environment_sha256!==this.sc.integrated_environment_result_sha256||
     source.terrain_sha256!==this.sc.terrain_contract_sha256||source.t_s!==t||
     source.latitude_deg!==lat||source.longitude_deg!==lon||source.height_m!==height||
     optics.model!=='atmospheric_optics_v4')throw Error('SOURCE_MISMATCH');
   if(spectralContext(source,this.t,this.lat,this.lon,this.observerHeight())==='expired')return;
   if(optics.quality==='UNAVAILABLE'){this.optics.setSpectral(null,optics.reason);return}
   const lut=optics.sky_view;
   const bound=optics.source;
   if(bound.run_id!==source.run_id||bound.initial_sha256!==source.initial_sha256||
     bound.environment_sha256!==source.environment_sha256||bound.terrain_sha256!==source.terrain_sha256||
     bound.t_s!==t||bound.latitude_deg!==lat||bound.longitude_deg!==lon||bound.height_m!==height||
     bound.optical_surface_altitude_m!==source.optical_surface_altitude_m||
     !/^[0-9a-f]{64}$/.test(optics.optics_sha256)||lut.projection!=='AZIMUTH_SIGNED_SQRT_ELEVATION'||
     lut.size[0]!==64||lut.size[1]!==32||lut.linear_srgb.length!==64*32*3||
     !lut.linear_srgb.every(Number.isFinite)||optics.stars.length!==3||
     optics.stars.some((star,i)=>star.id!==STAR_IDS[i]||star.direction_enu.length!==3||
      !star.direction_enu.every(Number.isFinite)||!(star.angular_radius_rad>0)||
      !(star.visible_disk_fraction>=0&&star.visible_disk_fraction<=1)||
      star.direct_color.linear_srgb.length!==3||!star.direct_color.linear_srgb.every(Number.isFinite)))
    throw Error('INVALID_V4_LIGHTING_FRAME');
   this.optics.setSpectral(optics);
  }catch(error){
   if(!abort.signal.aborted){this.optics.markSpectralRefreshFailed('V4_REQUEST_FAILED '+String(error));
    this.spectralQuery=null;this.spectralRetryAfter=performance.now()+1500;}
  }finally{
   if(this.spectralAbort===abort)this.spectralAbort=null;
  }
 }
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
  try{const e=await environmentPoint(this.id,query.t,query.lat,query.lon,query.view,abort.signal,!!(this.sc.has_surface_water||this.sc.water_surface_visible)&&!vacuumArchive(this.sc));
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
    +(optics.warnings.length?' · '+optics.warnings.join(' / '):'');const style=surfaceStyle(e);this.terrain.setSurfaceStyle(style);if(!this.profile.has('weather')&&!vacuumArchive(this.sc))this.weather.update(e,this.feet);
   this.terrain.setHaze(this.weather.heightHaze);this.details.style(style);this.exploration.surface(style);
   const temp=environmentField(e,'surface_temperature'),air=environmentField(e,'air_temperature'),pressure=environmentField(e,'surface_pressure'),humidity=environmentField(e,'relative_humidity'),east=environmentField(e,'eastward_wind'),north=environmentField(e,'northward_wind'),cloud=environmentField(e,'cloud_fraction'),rain=environmentField(e,'precipitation_rate'),w=weatherState(e);
   get('#environment').textContent='地表 '+formatField(temp)+'　空气 '+formatField(air)+'　气压 '+formatField(pressure,0)+'　湿度 '+(humidity.value===null?'不可用 ['+humidity.quality+']':(humidity.value*100).toFixed(1)+'% ['+humidity.quality+']');
   get('#weather').textContent='天气 '+w.state+'　相态 '+w.phase+'　风 '+(east.value===null||north.value===null?'不可用':Math.hypot(east.value,north.value).toFixed(1)+' m/s')+'　云 '+(cloud.value===null?'不可用':(cloud.value*100).toFixed(0)+'%')+'　降水 '+formatField(rain,6)+(w.events.length?'　事件 '+w.events.join(', '):'');
   const procedural=e.procedural_environment;
   const proceduralWeather=procedural?.water_weather.state;
   const weatherLabels={CLEAR:'晴',CLOUDY:'有云',RAIN_LIKE:'雨景',SNOW_LIKE:'雪景'};
   const liquids=procedural?.nonwater_liquids.candidates
    .filter(candidate=>candidate.status==='CONDENSATION_PLAUSIBLE').map(candidate=>candidate.formula)??[];
   const vent=procedural?.volcanic_vent;
   const priors=[
    proceduralWeather?weatherLabels[proceduralWeather]:'',
    liquids.length?'可能凝结 '+liquids.join('、'):'',
    vent?.selected?(vent.type==='CRYOVOLCANIC'?'冰火山候选':'火山候选'):'',
   ].filter(Boolean);
   get('#procedural-environment').textContent=priors.length?'程序化环境 · '+priors.join('　'):'';
   const dynamics=e.surface_dynamics, waveSource=dynamics?.source;
   this.terrain.setSurfaceDynamics(waveSource?.run_id===this.id&&Math.abs(waveSource.t_s-query.t)<1e-6&&
     waveSource.environment_sha256===this.sc.integrated_environment_result_sha256&&
     waveSource.terrain_sha256===this.sc.terrain_contract_sha256?dynamics??null:null);
   const palette=surfacePalette(style,this.sc.environment_material_profile);
   get('#material').textContent='地表材质：'+palette.label+'　液水 '+(style.liquidWater*100).toFixed(1)+'%　冰 '+(style.ice*100).toFixed(1)+'%　熔融物质 '+(style.magma*100).toFixed(1)+'%　'+(style.uncertain?'UNCERTAIN':'组成先验/归档相态');
   get('#quality-state').textContent='模型 '+String(e.model_id??'unknown')+' · '+String(e.fidelity_mode??'quality unknown')+' · '+String(e.result_sha256??'').slice(0,12);
  }catch(error){
   if(serial!==this.serial)return;
   this.env=null;this.optics.setFrame(null);this.terrain.setSurfaceDynamics(null);
   get('#optics-status').textContent='大气光学 UNAVAILABLE';
   get('#environment').textContent='环境不可用：'+String(error);
   get('#weather').textContent='天气 UNAVAILABLE';get('#material').textContent='地表相态 UNAVAILABLE';
   get('#procedural-environment').textContent='';
   get('#quality-state').textContent='UNAVAILABLE';
  }finally{if(serial===this.serial)this.pending=false}
 }
 private updatePosition(dt:number){
  this.lat=this.motion.site.latitude;this.lon=this.motion.site.longitude;
  const clearance=this.flight.active?this.flightClearance:0;
  this.camera.minZ=.05+1.55*(-Math.expm1(-clearance/2000));
  this.camera.maxZ=Math.max(500000,1.4*Math.sqrt(clearance*(2*this.sc.radius_m+clearance)));
  this.terrain.update(this.lat,this.lon,[this.camera.position.x,this.camera.position.y,this.camera.position.z],clearance);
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
  if(document.hidden){this.lastFrame=started;return}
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
   this.optics.disableLocalRendering();
   this.ui.crosshair.hidden=true;
   this.updateClouds();
   const submit=performance.now();
   this.scene.render();this.monitor.frame(interval,submit-started,performance.now()-submit);
   this.ui.timeText.textContent='t='+this.t.toFixed(2)+' / '+this.endT.toFixed(2)+' s';
   if(this.monitor.publish){
    get('#position').textContent='纬度 '+this.lat.toFixed(6)+'°　经度 '+this.lon.toFixed(6)+'°';
    get('#optics-status').textContent=vacuumArchive(this.sc)?'VACUUM · DIRECT_STELLAR_LIGHT':'orbital_atmosphere_proxy · V4_LOCAL_VIEW_ONLY';
   }
   this.diagnostics();if(this.monitor.publish)this.metrics();
   return;
  }
  this.updatePosition(dt);
  const eyeHeight=this.observerHeight();
  const stars=this.optics.render(dt,this.t,this.lat,this.lon,eyeHeight,this.camera.position,
    !this.post&&!this.disabledEffects.has('hdr'),this.artOptions.get('exposure')==='auto');
  void this.refreshSpectral(eyeHeight);
  this.weather.setClearance(this.flight.active?this.flightClearance:0);
  this.terrain.setHaze(this.weather.heightHaze);
  this.weather.tick(this.feet,dt);
  this.updateClouds();
  this.terrain.tickMaterials(dt,this.optics.skyLighting,this.optics.waterGlints,this.optics.skyReflection,this.optics.surfaceBounce,
   this.weather.groundFog,this.groundReference);
  if(!this.profile.has('shadows')&&!this.disabledEffects.has('terrain-shadow'))this.shadows.update(this.feet,this.motion.feetM,this.optics.starLights,this.quality,
   (x,z)=>this.terrain.groundAt(x,z));
  if(!this.flight.active&&!this.profile.has('devices'))this.exploration.tick(this.feet,started,this.camera.rotation.y,this.quality);
  if(!this.profile.has('rocks')&&!this.disabledEffects.has('rock-instances'))this.details.tick(this.motion.site,this.quality,this.flight.active?this.flightClearance:0,{
   yaw:this.camera.rotation.y,fov:this.camera.fov,pixels:this.engine.getRenderHeight(),
   velocity:[this.flight.velocity[0],this.flight.velocity[1]],
  });
  if(!this.disabledEffects.has('terrain-shadow'))this.lighting.update(this.quality,this.optics.starLights,this.feet,
   ()=>[...this.astronaut.root.getChildMeshes(),...this.exploration.shadowCasters]);
  if(!this.disabledEffects.has('science-requests'))void this.refresh(false,eyeHeight);
  if(this.monitor.publish){
   get('#stars').textContent=stars.join('　');
   if(this.optics.actualModel)get('#optics-status').textContent=this.optics.actualModel+
    (this.optics.fallbackReason?' · '+this.optics.fallbackReason:' · 可见光单次分子散射');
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
 private updateClouds(){
  const clouds=this.clouds;
  if(!clouds)return;
  const requested=Math.min(this.endT,Math.max(this.startT,Math.floor(this.t/300)*300));
  const key=[requested,Math.floor(this.lat/3),Math.floor(this.lon/3)].join('/');
  const now=performance.now();
  if(key!==this.cloudQuery&&now-this.cloudUpdatedAt>=900&&
   (!this.disabledEffects.has('science-requests')||!this.cloudQuery)){
   this.cloudQuery=key;this.cloudUpdatedAt=now;
   this.cloudAbort?.abort();
   const abort=new AbortController();this.cloudAbort=abort;
   void atmosphereDiagnostics(this.id,requested,this.lat,this.lon,abort.signal).then(data=>{
    if(abort.signal.aborted)return;
    if(data.run_id!==this.id||data.initial_sha256!==this.hash||
       data.terrain_sha256!==this.sc.terrain_contract_sha256||
       data.environment_sha256!==this.sc.integrated_environment_result_sha256){
     clouds.setField(null);return;
    }
    clouds.setField(data);
   }).catch(()=>{if(!abort.signal.aborted)clouds.setField(null)});
  }
  const frame=this.flightGlobal?null:this.terrain.renderFrame;
  const vectors:Vec3[]=[],powers:number[]=[];
  if(frame){
   for(const star of this.optics.starLights){
    const direction=star.direction.negate();
    const target=localToEcef(frame,direction.x,direction.y,direction.z);
    vectors.push(normalize(sub(target,frame.originEcef)));powers.push(star.intensity);
   }
  }else{
   const params=this.sc.parameters;
   const basis=inertialToFixedBasis(params.rotation_axis??[0,0,1],
    (params.rotation_rate_rad_s??0)*this.t+params.longitude_phase_rad);
   const positions=interpolateSystem(this.track,this.t),planet=positions?.['planet-1'];
   for(const id of STAR_IDS){
    const body=this.starBodies.find(item=>item.id===id),point=positions?.[id];
    if(!point||!planet){vectors.push([0,0,0]);powers.push(0);continue}
    const ray=sub(point,planet);
    vectors.push(basisProject(basis,normalize(ray)));
    powers.push((body?.luminosity_w??0)/(4*Math.PI*length(ray)**2));
   }
  }
  const camera=this.scene.activeCamera as FreeCamera;
  clouds.update(camera,frame,this.t,this.quality,this.systemView,vectors,powers,
   this.optics.cloudLightColors(!frame),this.optics.skyLighting);
  this.terrain.cloudShadow=this.artOptions.get('cloud-shadow')==='0'||this.disabledEffects.has('cloud-ground-shadow')?null:clouds.shadow;
 }
 private holdInput(){this.keys.clear();this.jumpQueued=false;this.motion.stopHorizontal()}
 private pose():SavedPose{
  const yaw=this.camera.rotation.y,heading=this.motion.heading;
  return {latitudeDeg:this.lat,longitudeDeg:this.lon,heightM:this.motion.feetM+2,
   camera:this.first?'first':'third',cameraDistanceM:this.cameraArm.distance,
   yaw:Math.atan2(Math.sin(yaw),Math.cos(yaw)),heading:Math.atan2(Math.sin(heading),Math.cos(heading)),pitch:this.camera.rotation.x};
 }
 private applyPose(pose:SavedPose){
  this.motion.reset({latitude:pose.latitudeDeg,longitude:pose.longitudeDeg},pose.heightM-2);
  this.motion.heading=pose.heading??pose.yaw;
  this.first=pose.camera==='first';this.cameraArm.distance=pose.cameraDistanceM;this.cameraArm.reset();
  this.camera.rotation.set(pose.pitch,pose.yaw,0);
 }
 private imported(save:GameSave){
  const p=save.player;
  this.holdInput();this.applyPose(p);this.terrain.setOrigin(p.latitudeDeg,p.longitudeDeg);
  this.t=save.archiveT;this.playing=false;this.ui.play.textContent='播放';this.ui.time.value=String(this.t);
  this.updatePosition(0);this.resetSpectral();this.optics.setFrame(null);void this.refresh(true);
 }
 private reset(){this.relocate(0,0)}
 private relocate(latitude:number,longitude:number){
  const started=performance.now();
  this.exploration?.cancelScan();this.motion.reset({latitude,longitude});this.holdInput();
  this.terrain.setOrigin(latitude,longitude);this.cameraArm.reset();
  this.monitor.rebase(performance.now()-started);
  this.updatePosition(0);
  this.resetSpectral();this.optics.setFrame(null);void this.refresh(true);
  this.metrics();
 }
 private save(){
  if(this.retired||this.observation||this.profile.size||this.disabledEffects.size||this.flight.active)return;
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
    suit:this.astronaut.diagnostics(),reference:this.reference,haze:this.weather.heightHaze,groundFog:this.weather.groundFog};
   this.lastArtDiagnostic=now;
  }
  const viewer=this.scene.activeCamera as FreeCamera;
  window.__P1_DIAGNOSTICS__={
   runId:this.id,latitudeDeg:this.lat,longitudeDeg:this.lon,terrainMeshes:this.terrain.meshCount,
   simulationTimeS:this.t,terrainHash:this.sc.terrain_contract_sha256,observation:!!this.observation,
   uniqueTileKeys:this.terrain.meshCount,environmentHash:this.env?String(this.env.result_sha256??''):null,
   webGlVersion:'webGLVersion' in this.engine?this.engine.webGLVersion:0,firstPerson:this.first,elevationM:this.worldElevation,
   observerHeightM:this.observerHeight(),viewPitchDeg:-this.camera.rotation.x*180/Math.PI,
   fovDeg:this.camera.fov*180/Math.PI,optics:this.optics.diagnostics(),
   movement:this.motion.state,feetM:this.motion.feetM,speedMps:this.motion.speed,
   cameraDistance:this.cameraArm.resolvedDistance,scans:this.exploration.scanCount,
   markers:this.exploration.markerCount,pendingTiles:this.terrain.pendingCount,quality:this.quality,
   art:this.artDiagnostic,
   lamp:this.lamp.isEnabled(),viewYaw:this.camera.rotation.y,playerHeading:this.motion.heading,
   clouds:this.clouds?.stats,
   orbitRendering:this.flightGlobal?this.flightVisual?.sampling:undefined,
   renderCamera:{frame:this.systemView?'system-render':this.flightGlobal?'planet-render':'local-ENU-metres',
    position:viewer.position.asArray(),rotation:viewer.rotation.asArray(),fovDeg:viewer.fov*180/Math.PI,
    near:viewer.minZ,far:viewer.maxZ,planetAngularDiameterDeg:this.flightGlobal?this.flightVisual!.angularDiameterDeg:null,
    originFixedM:this.flightGlobal?[0,0,0]:this.terrain.renderOrigin},
   flight:{mode:this.flight.mode,heightM:this.flight.height,clearanceM:this.flightClearance,
    speedMps:this.flight.speed,system:this.systemView,stars:this.flightVisual?.observedStars??0},
   expedition:this.exploration.diagnostics(),
  };
 }
 dispose(){
  this.lifetime.abort();this.envAbort?.abort();this.spectralAbort?.abort();this.cloudAbort?.abort();
  if(this.saveTimer!==null)window.clearInterval(this.saveTimer);
  if(this.availabilityTimer!==null)window.clearInterval(this.availabilityTimer);
  this.engine.stopRenderLoop();
  this.post?.dispose();this.lighting.dispose();this.astronaut.dispose();this.details?.dispose();this.exploration?.dispose();
  this.clouds?.dispose();this.weather?.dispose();this.flightVisual?.dispose();this.jetpack?.dispose();this.terrain?.dispose();this.assets.dispose();
  this.monitor.dispose();
  delete window.__P239_PERFORMANCE_REPORT__;
  this.scene.dispose();this.engine.dispose();
 }
 private performanceReport(){
  const width=this.engine.getRenderWidth(),height=this.engine.getRenderHeight();
  const optics=this.optics.diagnostics(),clouds=this.clouds?.stats??null;
  return {
   schema_version:'p239-performance-report-v1',gameVersion:buildVersion.version,gitCommit:__GAME_GIT_COMMIT__,
   world:{worldId:this.world.world_id,revisionId:this.world.revision_id,runId:this.world.run_id,
    orbitSha256:this.manifest.orbit_sha256,initialStateSha256:this.hash,environmentSha256:this.sc.integrated_environment_result_sha256,
    terrainSha256:this.sc.terrain_contract_sha256},
   observation:{t_s:this.t,latitude_deg:this.lat,longitude_deg:this.lon,altitude_m:this.observerHeight(),
    camera:window.__P1_DIAGNOSTICS__?.renderCamera},quality:this.quality,
   graphics:this.graphics,internalSize:[width,height],viewport:[innerWidth,innerHeight],
   adaptiveResolution:this.adaptiveEnabled,disabledEffects:[...this.disabledEffects],legacyProfile:[...this.profile],
   optics,clouds,art:window.__P1_DIAGNOSTICS__?.art,postProcessing:!!this.post,
   knownTextureBytesEstimate:{weather:clouds?.weatherBytesEstimate??0,detail:clouds?.noiseBytesEstimate??0,
    hdrColor:optics.output.target==='rgba16f'?width*height*8:0},
   statistics:this.monitor.snapshot(this.terrain),trace:this.monitor.report(),
  };
 }
 private downloadPerformance(){
  const url=URL.createObjectURL(new Blob([JSON.stringify(this.performanceReport(),null,2)],{type:'application/json'}));
  const link=document.createElement('a');link.href=url;link.download='threebody-performance.json';link.click();
  window.setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
 private metrics(){
  const m=this.monitor.snapshot(this.terrain);
  window.__P1_METRICS__=m;this.diagnostics();
  if(this.artOptions.get('diagnostics')==='1')get('#render-diagnostic-values').textContent=
    JSON.stringify({optics:this.optics.diagnostics(),clouds:this.clouds?.stats,
     water:this.terrain.waterDiagnostics,viewport:[this.engine.getRenderWidth(),this.engine.getRenderHeight()],
     graphics:this.graphics,orbit:this.flightVisual?.sampling,
     draws:m.drawCalls,triangles:m.activeTriangles,p95Ms:m.frameP95Ms,gpuMs:m.gpuMs},null,2);
 }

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
   const requestedGraphics=requestedBackend(url.get('backend'));
   let graphics=await createGraphics(ui.canvas,requestedGraphics,url.get('msaa')==='1');
   if(url.get('recovered')==='WEBGPU_DEVICE_LOST'){
    graphics.capabilities.backendRequested='webgpu';
    graphics.capabilities.fallbackReason='WEBGPU_DEVICE_LOST';
   }
   const initialize=async()=>{
    ui.canvas=graphics.canvas;
    try{
     game=new Game(world,ui,observation,graphics);await game.init();
    }catch(error){
     if(game)game.dispose();else graphics.engine.dispose();
     game=undefined;
     throw error;
    }
   };
   try{await initialize()}catch(error){
    if(!graphics.engine.isWebGPU)throw error;
    const replacement=ui.canvas.cloneNode(false) as HTMLCanvasElement;
    ui.canvas.replaceWith(replacement);
    graphics=await createGraphics(replacement,'webgl',url.get('msaa')==='1');
    graphics.capabilities.backendRequested=requestedGraphics;
    graphics.capabilities.fallbackReason='WEBGPU_SCENE_INIT_FAILED: '+String(error);
    await initialize();
   }
   entered=true;window.clearInterval(timer);
   ui.chooser.hidden=true;ui.hud.hidden=false;ui.map.hidden=false;ui.crosshair.hidden=false;
   get('#settings').hidden=false;
  }catch(error){game?.dispose();enter.disabled=false;ui.state.textContent='进入失败：'+String(error)}
  finally{starting=false}
 };
 await update();
 if(url.get('enter')==='1'&&selected()?.run_id===url.get('run'))enter.click();
}
