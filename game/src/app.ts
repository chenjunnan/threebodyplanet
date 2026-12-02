import {FreeCamera} from '@babylonjs/core/Cameras/freeCamera';
import {Engine} from '@babylonjs/core/Engines/engine';
import {SpotLight} from '@babylonjs/core/Lights/spotLight';
import {Vector3} from '@babylonjs/core/Maths/math';
import {Scene} from '@babylonjs/core/scene';
import {bodies,environmentPoint,listRuns,scenario,trajectory,type EnvironmentPoint,type OpticalView,type Scenario} from './api';
import {environmentField,formatField,surfaceStyle,weatherState} from './environment';
import {OpticalSkyVisual} from './optics-visual';
import {wrapLongitudeDeg} from './physics';
import {loadPlayer,storePlayer} from './save';
import {surfacePalette} from './surface-material';
import {TerrainManager} from './terrain-manager';
import {WeatherVisual} from './weather-visual';
import {Astronaut} from './astronaut';
import {ThirdPersonCamera} from './third-person-camera';
import {PlayerMotion} from './player-motion';
import {Exploration} from './exploration';
import {ShadowProxies} from './shadow-proxies';
import {PerformanceMonitor} from './performance-monitor';

interface Ui{canvas:HTMLCanvasElement;chooser:HTMLElement;runs:HTMLSelectElement;state:HTMLElement;hud:HTMLElement;map:HTMLElement;crosshair:HTMLElement;time:HTMLInputElement;timeText:HTMLElement;play:HTMLButtonElement;speed:HTMLSelectElement;movementSpeed:HTMLSelectElement;quality:HTMLSelectElement}
type Metrics=ReturnType<PerformanceMonitor['snapshot']>;
declare global {
 interface Window {
  __P1_GAME_READY__?:boolean;
  __P1_METRICS__?:Metrics;
  __P1_DIAGNOSTICS__?:{
   runId:string;latitudeDeg:number;longitudeDeg:number;terrainMeshes:number;uniqueTileKeys:number;
   environmentHash:string|null;webGlVersion:number;firstPerson:boolean;
   optics:ReturnType<OpticalSkyVisual['diagnostics']>;
   movement:string;feetM:number;speedMps:number;cameraDistance:number;
   scans:number;markers:number;pendingTiles:number;quality:number;lamp:boolean;
  };
 }
}
function get<T extends HTMLElement>(selector:string):T{const node=document.querySelector<T>(selector);if(!node)throw Error('missing '+selector);return node}
function makeUi(root:HTMLElement):Ui{
 root.innerHTML=[
  '<canvas id="world"></canvas><section id="chooser"><h1>三体星 · 行星探索</h1>',
  '<p>选择具有 M5A 与 M7.2/M7.3 归档的世界</p><select id="runs"></select>',
  '<button id="enter">进入世界</button><p id="state"></p></section>',
  '<div id="hud" hidden><b id="name"></b> <span id="quality-state"></span>',
  '<div id="position"></div><div id="environment"></div><div id="stars"></div>',
  '<div id="optics-status"></div><div id="weather"></div><div id="material"></div><div id="interaction"></div><div class="timeline">',
  '<button id="play">暂停</button><input id="time" type="range"><span id="time-text"></span>',
  '<select id="speed"><option value="1">1×</option><option value="60" selected>60×</option>',
  '<option value="3600">3600×</option></select></div>',
  '<small>WASD · Shift 奔跑 · Space 跳跃 · 滚轮调镜头 · V 视角 · E 扫描 · N 放信标 · F 照明 · H 显隐 HUD · R 重置 · Esc 释放鼠标</small></div>',
  '<aside id="map" hidden><canvas id="map-canvas" width="300" height="160" aria-label="全球传送地图"></canvas>',
  '<div>点击地图传送 · 黄点为当前位置</div></aside>',
  '<aside id="settings" hidden><label>画质 <select id="graphics-quality"><option value="1">高</option>',
  '<option value="1.5" selected>中</option><option value="2">低</option></select></label> ',
  '<label>移动速度 <select id="movement-speed"><option value="1" selected>1×</option>',
  '<option value="10">10×</option><option value="100">100×</option>',
  '<option value="1000">勘察 1000×</option></select></label></aside>',
  '<div id="crosshair" hidden>＋</div>',
 ].join('');
 return{canvas:get('#world'),chooser:get('#chooser'),runs:get('#runs'),state:get('#state'),hud:get('#hud'),map:get('#map'),crosshair:get('#crosshair'),time:get('#time'),timeText:get('#time-text'),play:get('#play'),speed:get('#speed'),movementSpeed:get('#movement-speed'),quality:get('#graphics-quality')};
}

class Game{
 private engine:Engine;private scene:Scene;private camera:FreeCamera;
 private astronaut:Astronaut;private cameraArm:ThirdPersonCamera;private readonly motion=new PlayerMotion();
 private lamp:SpotLight;
 private shadows:ShadowProxies;private exploration!:Exploration;private monitor:PerformanceMonitor;
 private readonly feet=Vector3.Zero();private jumpQueued=false;private quality=1.5;
 private envAbort:AbortController|null=null;private saveTimer:number|null=null;
 private readonly lifetime=new AbortController();
 private terrain!:TerrainManager;private weather!:WeatherVisual;private sc!:Scenario;
 private optics:OpticalSkyVisual;private hash='';
 private t=0;private startT=0;private endT=0;private lat=0;private lon=0;
 private first=false;private playing=true;private hudVisible=true;private keys=new Set<string>();
 private env:EnvironmentPoint|null=null;private lastEnv=-Infinity;private serial=0;private pending=false;
 private lastQuery:{t:number;lat:number;lon:number;view:OpticalView}|null=null;
 private lastFrame=performance.now();
 private mapBase:HTMLCanvasElement|null=null;
 private lastMapPixel='';
 private groundReference=0;
 private worldElevation=0;
 constructor(private id:string,private ui:Ui){
  this.engine=new Engine(ui.canvas,true,{preserveDrawingBuffer:false,stencil:false});
  this.scene=new Scene(this.engine);this.scene.clearColor.set(0,0,0,1);
  this.camera=new FreeCamera('camera',new Vector3(0,4,-8),this.scene);this.camera.minZ=.05;this.camera.maxZ=500000;this.camera.fov=1.05;
  this.lamp=new SpotLight('suit-lamp',Vector3.Zero(),Vector3.Forward(),1.05,2,this.scene);
  this.lamp.diffuse.set(.70,.85,1);this.lamp.range=30;this.lamp.intensity=1.4;
  this.lamp.setEnabled(false);
  this.astronaut=new Astronaut(this.scene);
  this.cameraArm=new ThirdPersonCamera(this.camera);
  this.shadows=new ShadowProxies(this.scene);
  this.monitor=new PerformanceMonitor(this.scene);
  this.optics=new OpticalSkyVisual(this.scene);this.controls();
 }
 async init(){
  const[meta,track]=await Promise.all([bodies(this.id),trajectory(this.id)]);
  if(!track.samples.length)throw Error('M5A 没有已提交轨道');
  this.hash=meta.initial_state_sha256;this.startT=track.range_start_s;this.endT=track.range_end_s;this.t=this.startT;
  this.sc=await scenario(this.id,this.t);this.startT=Math.max(this.startT,this.sc.integrated_environment_coverage_s[0]);this.endT=Math.min(this.endT,this.sc.integrated_environment_coverage_s[1]);this.t=this.startT;if(this.startT>this.endT)throw Error('M5A 与环境归档没有共同时间覆盖');const saved=loadPlayer(this.id,this.hash);
  if(saved){
   this.lat=saved.latitudeDeg;this.lon=saved.longitudeDeg;this.first=saved.camera==='first';
   if(saved.cameraDistanceM!==undefined)this.cameraArm.distance=saved.cameraDistanceM;
  }
  this.motion.reset({latitude:this.lat,longitude:this.lon},(saved?.heightM??2)-2);
  this.terrain=new TerrainManager(this.scene,this.sc,this.lat,this.lon);
  this.weather=new WeatherVisual(this.scene);
  this.exploration=new Exploration(this.scene,this.sc.radius_m,{latitude:this.lat,longitude:this.lon});
  this.setQuality();this.timeline();
  this.updatePosition(0);this.map();
  await Promise.all([this.refresh(true),this.terrain.prepare(this.lat,this.lon)]);
  this.lastFrame=performance.now();
  this.monitor.markReady();
  this.engine.runRenderLoop(()=>this.frame());
  this.saveTimer=window.setInterval(()=>this.save(),5000);
  addEventListener('beforeunload',()=>this.save(),{signal:this.lifetime.signal});
  window.__P1_GAME_READY__=true;this.metrics();
 }
 private controls(){
  const life={signal:this.lifetime.signal};
  addEventListener('keydown',e=>{
   if(e.target instanceof HTMLSelectElement || e.target instanceof HTMLInputElement)return;
   this.keys.add(e.code);
   if(!e.repeat&&e.code==='KeyV'){this.first=!this.first;this.cameraArm.reset()}
   if(!e.repeat&&e.code==='KeyF')this.lamp.setEnabled(!this.lamp.isEnabled());
   if(!e.repeat&&e.code==='KeyH'){
    this.hudVisible=!this.hudVisible;
    this.ui.hud.hidden=this.ui.map.hidden=get('#settings').hidden=!this.hudVisible;
   }
   if(e.code==='Space'){e.preventDefault();if(!e.repeat)this.jumpQueued=true}
   if(!e.repeat&&e.code==='KeyE')this.exploration?.interact();
   if(!e.repeat&&e.code==='KeyN')this.exploration?.place(this.motion.site,this.motion.heading);
   if(!e.repeat && e.code==='KeyR')this.reset();
  },life);
  addEventListener('blur',()=>{this.keys.clear();this.jumpQueued=false;this.motion.stopHorizontal()},life);
  addEventListener('keyup',e=>this.keys.delete(e.code),life);this.ui.canvas.onclick=()=>void this.ui.canvas.requestPointerLock();
  const mapCanvas=get<HTMLCanvasElement>('#map-canvas');
  mapCanvas.addEventListener('click',event=>{
   const bounds=mapCanvas.getBoundingClientRect();
   if(!bounds.width || !bounds.height)return;
   const x=(event.clientX-bounds.left)/bounds.width;
   const y=(event.clientY-bounds.top)/bounds.height;
   const latitude=Math.max(-89.9,Math.min(89.9,90-180*y));
   this.relocate(latitude,wrapLongitudeDeg(360*x-180));
   this.save();
  },life);
  addEventListener('mousemove',e=>{if(document.pointerLockElement!==this.ui.canvas)return;this.camera.rotation.y+=e.movementX*.002;this.camera.rotation.x=Math.max(-1.35,Math.min(1.35,this.camera.rotation.x+e.movementY*.002))},life);
  this.ui.canvas.addEventListener('wheel',event=>{event.preventDefault();this.cameraArm.zoom(event.deltaY)},{...life,passive:false});
  addEventListener('resize',()=>this.engine.resize(),life);this.ui.play.onclick=()=>{this.playing=!this.playing;this.ui.play.textContent=this.playing?'暂停':'播放'};
  this.ui.time.oninput=()=>{this.t=Number(this.ui.time.value);this.playing=false;this.ui.play.textContent='播放';this.optics.setFrame(null);void this.refresh(true)};
  this.ui.quality.onchange=()=>this.setQuality();
 }
 private setQuality(){
  this.quality=Number(this.ui.quality.value);
  this.engine.setHardwareScalingLevel(this.quality);
  this.terrain.setQuality(this.quality);this.weather.setQuality(this.quality);this.optics.setQuality(this.quality);
 }
 private timeline(){
  this.ui.time.min=String(this.startT);this.ui.time.max=String(this.endT);
  this.ui.time.step=String(Math.max(.001,(this.endT-this.startT)/20000));
  this.ui.time.value=String(this.t);
 }
 private observerHeight(){return this.worldElevation+this.camera.position.y-this.groundReference}
 private async refresh(force=false,heightM?:number){
  const now=performance.now();
  if(!force&&(this.pending||now-this.lastEnv<500))return;
  const direction=this.camera.getDirection(Vector3.Forward());
  const view:OpticalView={
   heightM:heightM??this.observerHeight(),
   elevationDeg:Math.asin(Math.max(-1,Math.min(1,direction.y)))*180/Math.PI,
   azimuthDeg:Math.atan2(direction.x,direction.z)*180/Math.PI,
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
    +(optics.warnings.length?' · '+optics.warnings.join(' / '):'');const style=surfaceStyle(e);this.terrain.setSurfaceStyle(style);this.weather.update(e,this.feet);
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
  const started=performance.now();
  const location=this.terrain.locate(this.lat,this.lon);
  if(location.rebased){this.cameraArm.reset();this.monitor.rebase(performance.now()-started)}
  this.worldElevation=location.elevationM;this.groundReference=location.groundY;
  const ground=this.terrain.support(this.lat,this.lon);
  this.feet.set(location.eastM,location.groundY+ground-location.elevationM+this.motion.feetM,location.northM);
  this.astronaut.update(dt,this.motion,this.feet,this.first);
  this.cameraArm.update(dt,this.feet,this.first,(x,z)=>this.terrain.groundAt(x,z),
    (x,z)=>this.exploration.blocksCamera(x,z));
  if(this.lamp.isEnabled()){
   this.lamp.position.set(this.feet.x,this.feet.y+1.65,this.feet.z);
   this.lamp.direction.copyFrom(this.camera.getDirection(Vector3.Forward()));
   this.lamp.direction.y-=.26;this.lamp.direction.normalize();
  }
  this.terrain.update(this.lat,this.lon,[this.camera.position.x,this.camera.position.y,this.camera.position.z]);
 }
 private frame(){
  const started=performance.now(),interval=started-this.lastFrame;
  const dt=Math.min(.05,interval/1000);this.lastFrame=started;
  if(this.playing){
   this.t=Math.min(this.endT,this.t+dt*Number(this.ui.speed.value));
   this.ui.time.value=String(this.t);
   if(this.t>=this.endT){this.playing=false;this.ui.play.textContent='播放'}
  }
  const axis=(positive:string,negative:string)=>Number(this.keys.has(positive))-Number(this.keys.has(negative));
  this.motion.step({
   forward:axis('KeyW','KeyS'),strafe:axis('KeyD','KeyA'),yaw:this.camera.rotation.y,
   run:this.keys.has('ShiftLeft')||this.keys.has('ShiftRight'),jump:this.jumpQueued,
   travel:Number(this.ui.movementSpeed.value),
  },dt,{
   radiusM:this.sc.radius_m,gravityMps2:this.sc.gravity_m_s2,
   support:site=>this.terrain.support(site.latitude,site.longitude),
   blocked:(site,radius)=>this.exploration.blocked(site,radius),
  });
  this.jumpQueued=false;
  this.updatePosition(dt);
  const eyeHeight=this.observerHeight();
  const stars=this.optics.render(dt,this.t,this.lat,this.lon,eyeHeight,this.camera.position);
  this.weather.tick(dt,this.feet,this.optics.displaySky);
  this.terrain.tickMaterials(dt,this.optics.displaySky);
  this.shadows.update(this.feet,this.motion.feetM,this.optics.starLights,this.quality,
   (x,z)=>this.terrain.groundAt(x,z));
  const condition=this.env?formatField(environmentField(this.env,'surface_temperature')):'温度不可用';
  const prompt=this.exploration.tick(dt,this.feet,
   site=>this.terrain.project(site.latitude,site.longitude),
   this.lat.toFixed(5)+'°, '+this.lon.toFixed(5)+'° · '+condition);
  if(get('#interaction').textContent!==prompt)get('#interaction').textContent=prompt;
  void this.refresh(false,eyeHeight);
  if(this.monitor.publish){
   get('#stars').textContent=stars.join('　');
   get('#position').textContent='纬度 '+this.lat.toFixed(6)+'°　经度 '+this.lon.toFixed(6)
    +'°　海拔 '+this.worldElevation.toFixed(1)+' m　动作 '+this.motion.state;
   get('#name').textContent=this.id;this.ui.timeText.textContent='t='+this.t.toFixed(2)+' / '+this.endT.toFixed(2)+' s';
  }
  this.map();this.scene.render();this.monitor.frame(interval,performance.now()-started);
  this.diagnostics();
  if(this.monitor.publish)this.metrics();
 }
 private map(){
  const canvas=get<HTMLCanvasElement>('#map-canvas');
  const context=canvas.getContext('2d');
  if(!context)return;
  if(!this.mapBase){
   const base=document.createElement('canvas');
   base.width=96;
   base.height=48;
   const baseContext=base.getContext('2d')!;
   const image=baseContext.createImageData(base.width,base.height);
   for(let y=0;y<base.height;y++){
    for(let x=0;x<base.width;x++){
     const latitude=90-(y+.5)/base.height*180;
     const longitude=-180+(x+.5)/base.width*360;
     const row=Math.min(23,Math.floor((1+Math.sin(latitude*Math.PI/180))*12));
     const col=Math.floor(x/base.width*48);
     const elevation=this.sc.regions?.[row*48+col]?.elevation_m??this.terrain.elevation(latitude,longitude);
     const offset=(y*base.width+x)*4;
     const wet=this.sc.water_surface_visible===true && elevation<this.sc.sea_level_m;
     const high=elevation>this.sc.parameters.relief_m*.45;
     image.data[offset]=wet?10:high?155:elevation>0?118:72;
     image.data[offset+1]=wet?55:high?145:elevation>0?96:68;
     image.data[offset+2]=wet?90:high?132:elevation>0?76:64;
     image.data[offset+3]=255;
    }
   }
   baseContext.putImageData(image,0,0);
   this.mapBase=base;
  }
  const {width,height}=canvas;
  const key=Math.round((this.lon+180)/360*width)+':'+Math.round((90-this.lat)/180*height);
  if(key===this.lastMapPixel)return;
  this.lastMapPixel=key;
  context.drawImage(this.mapBase,0,0,width,height);
  context.strokeStyle='#ffffff44';
  context.beginPath();
  for(let row=0;row<=8;row++){
   context.moveTo(0,row*height/8);
   context.lineTo(width,row*height/8);
  }
  for(let column=0;column<=12;column++){
   context.moveTo(column*width/12,0);
   context.lineTo(column*width/12,height);
  }
  context.stroke();
  context.fillStyle='#ffd35a';
  context.beginPath();
  context.arc((this.lon+180)/360*width,(90-this.lat)/180*height,4,0,Math.PI*2);
  context.fill();
 }
 private reset(){this.relocate(0,0)}
 private relocate(latitude:number,longitude:number){
  const started=performance.now();
  this.motion.reset({latitude,longitude});this.jumpQueued=false;this.keys.clear();
  this.terrain.setOrigin(latitude,longitude);this.cameraArm.reset();
  this.monitor.rebase(performance.now()-started);
  this.updatePosition(0);
  this.optics.setFrame(null);void this.refresh(true);
  this.metrics();
 }
 private save(){
  storePlayer({schema:'p1-player-save-v1',runId:this.id,sourceHash:this.hash,
   latitudeDeg:this.lat,longitudeDeg:this.lon,heightM:this.motion.feetM+2,camera:this.first?'first':'third',
   cameraDistanceM:this.cameraArm.distance,savedAt:new Date().toISOString()});
 }
 private diagnostics(){
  window.__P1_DIAGNOSTICS__={
   runId:this.id,latitudeDeg:this.lat,longitudeDeg:this.lon,terrainMeshes:this.terrain.meshCount,
   uniqueTileKeys:this.terrain.meshCount,environmentHash:this.env?String(this.env.result_sha256??''):null,
   webGlVersion:this.engine.webGLVersion,firstPerson:this.first,optics:this.optics.diagnostics(),
   movement:this.motion.state,feetM:this.motion.feetM,speedMps:this.motion.speed,
   cameraDistance:this.cameraArm.resolvedDistance,scans:this.exploration.scanCount,
   markers:this.exploration.markerCount,pendingTiles:this.terrain.pendingCount,quality:this.quality,
   lamp:this.lamp.isEnabled(),
  };
 }
 dispose(){
  this.lifetime.abort();this.envAbort?.abort();
  if(this.saveTimer!==null)window.clearInterval(this.saveTimer);
  this.engine.stopRenderLoop();
  this.scene.dispose();this.engine.dispose();
 }
 private metrics(){window.__P1_METRICS__=this.monitor.snapshot(this.terrain);this.diagnostics()}

}

export async function start(root:HTMLElement){
 const ui=makeUi(root);
 try{const runs=await listRuns();ui.runs.innerHTML=runs.map(run=>'<option value=\"'+run.run_id+'\">'+run.run_id+' · '+run.status+'</option>').join('');if(!runs.length){ui.state.textContent='没有可玩的 M5A 世界';return}
  const enter=get<HTMLButtonElement>('#enter');
  enter.onclick=async()=>{
   enter.disabled=true;
   ui.state.textContent='校验归档并加载近地地形…';
   let game:Game|undefined;
   try{
    game=new Game(ui.runs.value,ui);await game.init();
    ui.chooser.hidden=true;ui.hud.hidden=false;ui.map.hidden=false;ui.crosshair.hidden=false;
    get('#settings').hidden=false;
   }catch(error){game?.dispose();enter.disabled=false;ui.state.textContent='进入失败：'+String(error)}
  };
 }catch(error){ui.state.textContent='世界列表失败：'+String(error)}
}
