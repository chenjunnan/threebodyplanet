import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import { Engine } from '@babylonjs/core/Engines/engine';
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { ImageProcessingConfiguration } from '@babylonjs/core/Materials/imageProcessingConfiguration';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { Scene } from '@babylonjs/core/scene';
import { SurfaceLibrary } from './surface-library';
import { AssetManager, type ArtLease, type ArtQuality } from './asset-manager';
import { DeviceVisual, nominalDevice } from './device';

export async function startArtPreview(host:HTMLElement){
  host.innerHTML=`<canvas id="world" aria-label="美术三维预览"></canvas>
  <aside id="art-controls"><h1>三体星资产工坊</h1><a href="/game/">返回游戏</a>
  <label>预览对象 <select id="art-asset"></select></label>
  <label>网格与画质 <select id="art-quality"><option value="high">高</option><option value="medium" selected>中</option><option value="low">低</option></select></label>
  <label>光照 <select id="art-light"><option value="studio">侧光</option><option value="grazing">低角度</option><option value="night">夜侧</option></select></label>
  <label><input type="checkbox" id="art-power" checked> 供电</label>
  <label><input type="checkbox" id="art-motion"> 设备运转</label>
  <label><input type="checkbox" id="art-aces"> 工坊电影曝光</label>
  <label>灰尘 <input id="art-dust" type="range" min="0" max="1" step=".01" value=".12"></label>
  <label>冰霜 <input id="art-frost" type="range" min="0" max="1" step=".01" value="0"></label>
  <label>磨损 <input id="art-damage" type="range" min="0" max="1" step=".01" value="0"></label>
  <label>湿润 <input id="art-wet" type="range" min="0" max="1" step=".01" value="0"></label>
  <output id="art-result" aria-live="polite">正在读取资产清单</output></aside>`;
  const get=<T extends HTMLElement>(id:string)=>host.querySelector<T>(id)!;
  const canvas=get<HTMLCanvasElement>('#world'),engine=new Engine(canvas,true,{stencil:false});
  const scene=new Scene(engine);scene.clearColor.set(.047,.058,.082,1);
  const camera=new ArcRotateCamera('art-camera',.96,1.08,5,new Vector3(0,1,0),scene);
  camera.attachControl(canvas,true);camera.minZ=.012;camera.wheelDeltaPercentage=.025;
  camera.lowerBetaLimit=.18;camera.upperBetaLimit=1.53;
  const sun=new DirectionalLight('studio-key',new Vector3(-.45,-.74,.48),scene);
  sun.intensity=2.4;
  const ambient=new HemisphericLight('studio-fill',Vector3.Up(),scene);
  ambient.diffuse.set(.70,.84,1);ambient.groundColor.set(.28,.25,.23);ambient.intensity=.82;
  const ground=MeshBuilder.CreateGround('stage',{width:300,height:300},scene);
  const stage=new PBRMaterial('stage',scene);stage.albedoColor.set(.14,.17,.21);stage.roughness=.82;stage.metallic=0;
  ground.material=stage;ground.position.y=-.025;
  const object=new TransformNode('inspection-target',scene);
  const assets=new AssetManager(scene),catalog=await assets.catalog;
  const surface=new SurfaceLibrary(scene,assets,37);
  const sample=MeshBuilder.CreateSphere('pbr-surface-specimen',{diameter:1.0,segments:40},scene);
  sample.position.y=.53;sample.material=surface.material;sample.setEnabled(false);
  const surfaceBase=MeshBuilder.CreateCylinder('material-cut',{height:.092,diameter:1.25,tessellation:48},scene);
  surfaceBase.position.y=.02;surfaceBase.material=surface.material;surfaceBase.setEnabled(false);
  const atlas=catalog.get('surface-atlas');
  scene.imageProcessingConfiguration.toneMappingType=ImageProcessingConfiguration.TONEMAPPING_ACES;
  const menu=get<HTMLSelectElement>('#art-asset'),quality=get<HTMLSelectElement>('#art-quality');
  const result=get<HTMLOutputElement>('#art-result'),light=get<HTMLSelectElement>('#art-light');
  let revision=0, device:DeviceVisual|null=null, selected='';
  let diorama:{anchor:TransformNode;lease:ArtLease|null}[]=[];
  const clearDiorama=()=>{
    for(const part of diorama){part.lease?.release();part.anchor.dispose()}
    diorama=[];ground.material=stage;
  };
  for(const [type,label] of [['equipment','便携装备'],['stations','地表站点'],['structures','设施'],['rocks','岩石']]){
    const group=document.createElement('optgroup');group.label=label!;
    for(const value of catalog.values())if(value.asset_type===type){
      const option=new Option(value.label,value.asset_id);group.append(option);
    }
    if(group.children.length)menu.append(group);
  }
  if(atlas?.asset_type==='materials'){
    const group=document.createElement('optgroup');group.label='地貌材质';
    for(const item of atlas.materials)group.append(new Option(item.label,'material-'+item.id));
    menu.append(group);
  }
  const scenes=document.createElement('optgroup');scenes.label='布景';
  scenes.append(new Option('断层峡谷试景','scene-canyon'),new Option('前哨营地试景','scene-camp'));
  menu.append(scenes);
  const query=new URLSearchParams(location.search),chosen=query.get('asset')??'scanner';
  if([...menu.options].some(item=>item.value===chosen))menu.value=chosen;
  const value=(id:string)=>Number(get<HTMLInputElement>(id).value);
  const checked=(id:string)=>get<HTMLInputElement>(id).checked;
  const setState=()=>{
    scene.imageProcessingConfiguration.toneMappingEnabled=checked('#art-aces');
    device?.update({...nominalDevice,powered:checked('#art-power'),active:checked('#art-motion'),
    dustRatio:value('#art-dust'),frostRatio:value('#art-frost'),damageRatio:value('#art-damage'),wetnessRatio:value('#art-wet')},
    quality.value!=='low');
  };
  const load=async()=>{
    const rev=++revision,id=menu.value,q=quality.value as ArtQuality;
    result.textContent='正在加载资产';clearDiorama();
    if(id==='scene-canyon'||id==='scene-camp'){
      device?.dispose();device=null;selected='';sample.setEnabled(false);surfaceBase.setEnabled(false);
      const canyon=id==='scene-canyon';
      const pieces:[string,number,number,number,number][] = canyon?[
        ['strata-rust',-6,3,5.3,.24],['strata-grey',-11,12,7.8,-.36],['strata-fold',7,4,4.9,1.24],
        ['spire-square',4,13,3.5,-.25],['spire-needle',-6,19,4,.48],['boulder-slab',1,22,4,1.84],
        ['gravel-mixed',2,2,2.1,.12],['stone-spall',-1,3,2.3,1.11],['gravel-coarse',-2,-3,2.5,.43],
      ]:[['shelter',-3,1,1,.85],['energy-station',2.4,1,1,.21],['landing-beacon',.4,-2.1,1,-.1],
        ['workbench',4.4,2,1,.55],['modular-case',-3,-1.5,1,.37],['gravel-coarse',2,-1,1.3,0]];
      surface.sample(canyon?5:4);void surface.quality(q==='high'?1:q==='medium'?1.5:2);ground.material=surface.material;
      const requests=pieces.map(async ([part,x,z,s,angle])=>{
        const anchor=new TransformNode('set-'+part,scene);anchor.position.set(x,0,z);anchor.scaling.setAll(s);anchor.rotation.y=angle;
        const element={anchor,lease:null as ArtLease|null};diorama.push(element);
        const lease=await assets.instantiate(part,q,anchor);
        if(rev!==revision){lease?.release();return}
        element.lease=lease;
      });
      await Promise.all(requests);if(rev!==revision)return;
      camera.alpha=canyon?-1.59:-1.05;camera.beta=canyon?1.39:1.13;
      camera.target.set(0,canyon?2.6:1,canyon?8:0);camera.radius=canyon?24:14;
      camera.lowerRadiusLimit=2.2;camera.upperRadiusLimit=56;
      selected=id;result.textContent=(canyon?'断层峡谷':'前哨营地')+' · WebGL2 布景';return;
    }
    const surfaceEntry=atlas?.asset_type==='materials'?atlas.materials.find(m=>'material-'+m.id===id):null;
    if(surfaceEntry){
      device?.dispose();device=null;selected='';
      surface.sample(surfaceEntry.slot);
      await surface.quality(q==='high'?1:q==='medium'?1.5:2);
      if(rev!==revision)return;
      sample.setEnabled(true);surfaceBase.setEnabled(true);
      camera.target.set(0,.46,0);camera.radius=2.9;camera.lowerRadiusLimit=.8;camera.upperRadiusLimit=6.5;
      selected=id;result.textContent=`${surfaceEntry.label} · ${surface.stats().format}`;return;
    }
    sample.setEnabled(false);surfaceBase.setEnabled(false);
    const lease=await assets.instantiate(id,q,object,true);
    if(rev!==revision){lease?.release();return}
    device?.dispose();selected='';device=null;
    if(!lease){result.textContent='此资产不可用';return}
    camera.alpha=.96;camera.beta=1.08;
    const [lo,hi]=lease.lod.bounding_box;
    const extent=Math.max(...hi.map((x,i)=>x-lo[i]!));
    camera.target.set(0,(lo[1]+hi[1])*.5,0);camera.radius=extent*2.65;
    camera.lowerRadiusLimit=extent*.63;camera.upperRadiusLimit=extent*7;
    selected=id;device=new DeviceVisual(lease);setState();
    result.textContent=`${id} · ${lease.lod.triangle_count.toLocaleString()} 三角面 · ${lease.lod.material_count} 材质`;
  };
  menu.onchange=quality.onchange=()=>void load();
  light.onchange=()=>{
    const night=light.value==='night', low=light.value==='grazing';
    sun.direction.set(low?-.82:-.45,low?-.22:-.74,.48);
    sun.diffuse=low?new Color3(1,.55,.29):Color3.White();sun.intensity=night?.12:low?2.9:2.4;
    ambient.intensity=night?.18:.82;
  };
  for(const field of host.querySelectorAll<HTMLInputElement>('#art-controls input'))field.oninput=setState;
  // These diagnostics report the real instantiated scene for Chromium acceptance.
  Object.defineProperty(window,'__P231_PREVIEW__',{configurable:true,get:()=>({selected,
    animating:device?.animating??false,animationFrame:device?.lease.entries.animationGroups[0]?.animatables[0]?.masterFrame??null,
    sockets:device?.lease.lod.interaction_sockets??[],surface:surface.stats(),webGlVersion:engine.webGLVersion,
    activeMeshes:scene.getActiveMeshes().length,...assets.stats()})});
  engine.runRenderLoop(()=>scene.render());
  addEventListener('resize',()=>engine.resize());
  addEventListener('pagehide',()=>{revision++;device?.dispose();clearDiorama();surface.dispose();assets.dispose();engine.dispose()},{once:true});
  await load();
}
