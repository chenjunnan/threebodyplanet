import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { Scene } from '@babylonjs/core/scene';
import type { Vec3 } from '../physics';
import type { Site } from '../player-motion';
import type { Poi } from './poi';
import type { SurfaceStyle } from '../surface-material';
import { qualityName, type ArtQuality, type AssetManager } from '../art/asset-manager';
import { DeviceVisual, nominalDevice } from '../art/device';

export const poiAssetId=(poi:Poi)=>({BASE:'landing-beacon',MARKER:'marker',MINERAL:'mineral-sampler',
  LANDFORM:'geology',RELIC:'probe',ANOMALY:poi.key==='sky'?'observatory':poi.appearance==='relay'?'relay':'weather'})[poi.kind];
interface PoiArt {root:TransformNode;model:TransformNode;mesh:Mesh;material:StandardMaterial;device:DeviceVisual|null;
  ticket:number;quality:ArtQuality|null;id:string;contact:Mesh}


const palette:Record<Poi['kind'],Vec3>={BASE:[.18,.76,.82],MARKER:[.23,.67,.89],
  MINERAL:[.67,.28,1],LANDFORM:[.86,.58,.22],RELIC:[.80,.41,.19],ANOMALY:[.26,.77,.55]};
const variants:Record<string,Vec3>={metal:[.42,.62,.78],ember:[1,.38,.16]};

/** Owns only presentation. Cached IDs, discoveries and quests outlive these meshes. */
export class PoiRenderer {
  private readonly assets=new Map<string,PoiArt>();
  private ring:Mesh|null=null;
  private ringMaterial:StandardMaterial|null=null;
  private geometryKey='';
  private readonly scene:Scene;
  private readonly contactMaterial:StandardMaterial;
  private frost=0;
  private wetness=0;
  constructor(scene:Scene,private readonly manager:AssetManager){
    this.scene=scene;
    this.contactMaterial=new StandardMaterial('device-contact',scene);
    this.contactMaterial.disableLighting=true;this.contactMaterial.diffuseColor.set(0,0,0);
    this.contactMaterial.emissiveColor.set(0,0,0);this.contactMaterial.alpha=.24;
    this.contactMaterial.backFaceCulling=false;this.contactMaterial.zOffset=-1;
  }
  surface(style:SurfaceStyle){this.frost=style.ice;this.wetness=style.liquidWater}

  private create(poi:Poi){
    const scene=this.scene, parts:Mesh[]=[];
    const part=(mesh:Mesh,x:number,y:number,z:number)=>{mesh.position.set(x,y,z);parts.push(mesh);return mesh};
    const box=(name:string,width:number,height:number,depth:number,x:number,y:number,z:number)=>
      part(MeshBuilder.CreateBox(name,{width,height,depth},scene),x,y,z);
    const cylinder=(name:string,height:number,diameter:number,x:number,y:number,z:number)=>
      part(MeshBuilder.CreateCylinder(name,{height,diameter,tessellation:8},scene),x,y,z);
    if(poi.kind==='MINERAL'){
      for(const [i,x] of [-.36,-.04,.34].entries()){
        const crystal=part(MeshBuilder.CreateCylinder('sample-crystal',{
          diameterTop:.04,diameterBottom:.38-i*.04,height:1-i*.17,tessellation:5,
        },scene),x,.58-i*.05,.12*(i%2));
        crystal.rotation.z=(i-1)*.25;
      }
      cylinder('sample-seat',.18,1.1,0,.12,0);
    }else if(poi.kind==='LANDFORM'){
      for(const x of [-.52,.52])box('survey-upright',.14,1.65,.20,x,.86,0);
      box('survey-crossbar',1.33,.18,.23,0,1.61,0).rotation.z=.14;
      cylinder('survey-disc',.12,1,0,.10,0);
    }else if(poi.kind==='RELIC'){
      box('probe-body',.85,.54,.68,0,.48,0).rotation.z=.12;
      for(const x of [-.37,.37])box('probe-foot',.23,.32,.88,x,.20,0);
      cylinder('probe-antenna',.55,.10,0,.98,0).rotation.z=.35;
      box('probe-panel',1.24,.08,.43,.16,1.27,0).rotation.z=-.32;
    }else if(poi.kind==='ANOMALY'){
      cylinder('observation-plinth',.32,1.05,0,.20,0);
      cylinder('observation-mast',.83,.26,0,.65,0);
      const dish=part(MeshBuilder.CreateTorus('sky-target',{diameter:1.15,thickness:.105,tessellation:16},scene),0,1.19,0);
      dish.rotation.x=.66;
    }else{
      cylinder('beacon-base',.22,.59,0,.13,0);
      cylinder('beacon-mast',1.19,.08,0,.69,0);
      box('beacon-sensor',.28,.26,.28,0,1.33,0).rotation.y=Math.PI/4;
    }
    const mesh=Mesh.MergeMeshes(parts,true,true)!;
    mesh.name='expedition-'+poi.id;mesh.isPickable=false;
    const root=new TransformNode(mesh.name+'-anchor',scene), model=new TransformNode(mesh.name+'-body',scene);
    model.parent=root;mesh.parent=model;
    const material=new StandardMaterial(mesh.name,scene);
    material.specularPower=30;mesh.material=material;
    if(poi.access==='FLOATING_STATION'){
      const deck=MeshBuilder.CreateCylinder('floating-deck',{height:.12,diameter:2.2,tessellation:12},scene);
      deck.parent=root;deck.material=material;deck.isPickable=false;deck.position.y=.30;
      model.position.y=.36;
    }
    const contact=MeshBuilder.CreateDisc('device-ground-contact',{radius:poi.kind==='BASE' ? .50 : .65,tessellation:16},scene);
    contact.rotation.x=Math.PI/2;contact.position.y=.034;contact.parent=root;contact.material=this.contactMaterial;
    contact.isPickable=false;
    return {root,model,mesh,material,device:null,ticket:0,quality:null,id:poiAssetId(poi),contact} satisfies PoiArt;
  }

  update(near:readonly Poi[],focus:string|null,scanned:ReadonlySet<string>,project:(site:Site)=>Vec3,
    active:string|null,progress:number,version:string,quality=1.5){
    const key=quality+':'+version+':'+focus+':'+near.map(p=>p.id).join(',');
    if(this.geometryKey!==key){
      this.geometryKey=key;
      const ids=new Set(near.map(p=>p.id));
      for(const [id,asset] of this.assets)if(!ids.has(id)){
        this.remove(asset);this.assets.delete(id);
      }
      for(const poi of near){
        const asset:PoiArt=this.assets.get(poi.id)??this.create(poi);
        this.assets.set(poi.id,asset);
        asset.root.position.set(...project(poi.site));
        asset.contact.setEnabled(quality!==2);
        this.load(asset,qualityName(quality));
        const tint=variants[poi.appearance]??palette[poi.kind];
        asset.material.diffuseColor.set(...tint);
        const glow=poi.id===focus ? .76 : scanned.has(poi.id) ? .28 : .18;
        asset.material.emissiveColor.set(tint[0]*glow,tint[1]*glow,tint[2]*glow);
      }
    }
    for(const [id,p] of this.assets)p.device?.update({...nominalDevice,
      active:active===id,wetnessRatio:this.wetness,frostRatio:this.frost,dustRatio:id===focus ? .01 : .17,
      damageRatio:p.id==='probe' ? .31 : 0,energyRatio:scanned.has(id) ? .72 : 1},quality!==2);
    if(active){
      if(!this.ring){
        const wave=MeshBuilder.CreateTorus('scan-wave',{diameter:1,thickness:.033,tessellation:24},this.scene);
        const motes=Array.from({length:7},(_,i)=>{
          const angle=i*2*Math.PI/7;
          const mote=MeshBuilder.CreateBox('scan-mote',{size:.045+(i%3)*.013},this.scene);
          mote.position.set(.53*Math.sin(angle),.055+(i%3)*.045,.53*Math.cos(angle));
          mote.rotation.set(.6,angle,.45);return mote;
        });
        this.ring=Mesh.MergeMeshes([wave,...motes],true,true)!;
        this.ringMaterial=new StandardMaterial('scan-wave',this.scene);
        this.ringMaterial.disableLighting=true;this.ringMaterial.emissiveColor.set(.18,.94,1);
        this.ring.material=this.ringMaterial;this.ring.isPickable=false;
      }
      const target=this.assets.get(active)?.root;
      this.ring.setEnabled(!!target);
      if(target){
        this.ring.position.copyFrom(target.position);this.ring.position.y+=.22+progress*1.38;
        this.ring.rotation.y=progress*1.8;
        this.ring.scaling.setAll(.85+progress*2.25);
        this.ringMaterial!.alpha=.85-.55*progress;
      }
    }else if(this.ring){
      this.ring.dispose();this.ringMaterial?.dispose();this.ring=this.ringMaterial=null;
    }
  }
  private load(asset:PoiArt,quality:ArtQuality){
    if(asset.quality===quality)return;
    asset.quality=quality;const ticket=++asset.ticket;
    void this.manager.instantiate(asset.id,quality,asset.model,true).then(lease=>{
      if(asset.ticket!==ticket||asset.root.isDisposed()){lease?.release();return}
      asset.device?.dispose();asset.device=lease?new DeviceVisual(lease):null;
      asset.mesh.setEnabled(!lease);
    });
  }
  private remove(asset:PoiArt){
    asset.ticket++;asset.device?.dispose();asset.root.dispose();asset.material.dispose();
  }
  blocksCamera(x:number,z:number){
    for(const {root} of this.assets.values())if(Math.hypot(x-root.position.x,z-root.position.z)<.49)return true;
    return false;
  }
  get meshes(){return [...this.assets.values()].flatMap(asset=>asset.root.getChildMeshes().filter(m=>m!==asset.contact))}
  get count(){return this.assets.size}
  get diagnostics(){return {loaded:[...this.assets.values()].flatMap(a=>a.device?[a.id]:[]),
    animated:[...this.assets.values()].filter(a=>a.device?.animating).length}}
  dispose(){this.update([],null,new Set(),()=>[0,0,0],null,0,'disposed');this.contactMaterial.dispose()}
}
