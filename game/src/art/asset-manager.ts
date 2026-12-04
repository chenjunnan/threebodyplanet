import type { AssetContainer, InstantiatedEntries } from '@babylonjs/core/assetContainer';
import { LoadAssetContainerAsync } from '@babylonjs/core/Loading/sceneLoader';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Material } from '@babylonjs/core/Materials/material';
import type { Scene } from '@babylonjs/core/scene';

export type ArtQuality='high'|'medium'|'low';
export const qualityName=(scaling:number):ArtQuality=>scaling===1?'high':scaling===2?'low':'medium';
export const ART_VERSION='p231-art-v1';
const PATH=import.meta.env.BASE_URL+'art/';
export const artURL=(path:string)=>PATH+path;
export interface ArtFile {runtime_path:string;sha256:string;file_size_bytes:number}
export interface ModelLod extends ArtFile { triangle_count:number;material_count:number;
  bounding_box:[[number,number,number],[number,number,number]]; interaction_sockets:string[]; animation_count:number }
export type MapKind='color'|'normal'|'orm';
export interface AtlasLod {size:number;maps:Record<MapKind,Record<'ktx2'|'png',ArtFile>>}
interface Common {asset_id:string; label:string; asset_version:1; license:string}
export interface ModelAsset extends Common {asset_type:'rocks'|'equipment'|'stations'|'structures'|'character';lod_levels:Record<ArtQuality,ModelLod>}
export interface AtlasAsset extends Common {asset_type:'materials';lod_levels:Record<ArtQuality,AtlasLod>;
  materials:{id:string;label:string;slot:number}[]}
export type ArtAsset=ModelAsset|AtlasAsset;
export type ArtLease={entries:InstantiatedEntries;lod:ModelLod;release():void};
interface CachedModel {load:Promise<AssetContainer|null>;users:number;used:number;bytes:number;asset:string}
const NAME=/^[a-z0-9-]+\.(glb|ktx2|png)$/;
const LIMIT=18;
let register:Promise<unknown>|undefined;

export class AssetManager {
  private readonly models=new Map<string,CachedModel>();
  private readonly leases=new Set<ArtLease>();
  private readonly lifetime=new AbortController();
  readonly catalog:Promise<ReadonlyMap<string,ArtAsset>>;
  private disposed=false;
  private loadTime=0;
  private hits=0;
  private failed=0;
  constructor(private readonly scene:Scene){
    this.catalog=fetch(artURL('manifest.json'),{signal:this.lifetime.signal}).then(async r=>{
      if(!r.ok)throw Error('asset catalog missing');
      const result=await r.json() as {schema:number;version:string;assets:ArtAsset[]};
      if(result.schema!==1||result.version!==ART_VERSION||!Array.isArray(result.assets))throw Error('asset schema mismatch');
      return new Map(result.assets.filter(e=>e.asset_version===1&&/^[a-z0-9-]+$/.test(e.asset_id)).map(e=>[e.asset_id,e]));
    }).catch(()=>new Map<string,ArtAsset>());
  }
  async instantiate(id:string,quality:ArtQuality,parent:TransformNode,uniqueMaterials=false):Promise<ArtLease|null>{
    const asset=(await this.catalog).get(id);
    if(this.disposed||parent.isDisposed()||!asset||asset.asset_type==='materials')return null;
    const lod=asset.lod_levels[quality];
    if(!lod||!NAME.test(lod.runtime_path))return null;
    const key=lod.runtime_path;
    let record=this.models.get(key);
    if(!record){
      record={load:this.load(key),users:0,used:performance.now(),bytes:lod.file_size_bytes,asset:id};
      this.models.set(key,record);
    }else this.hits++;
    record.users++;
    const container=await record.load;
    if(!container||this.disposed||parent.isDisposed()){
      record.users--;this.trim();return null;
    }
    let entries:InstantiatedEntries;
    try{
      entries=container.instantiateModelsToScene(name=>name,uniqueMaterials,{doNotInstantiate:true});
    }catch{
      this.failed++;record.users--;this.trim();return null;
    }
    const cloned=new Set<Material>();
    for(const root of entries.rootNodes){
      (root as TransformNode).parent=parent;
      for(const mesh of (root as TransformNode).getChildMeshes()){
        mesh.isPickable=false;
        if(uniqueMaterials&&mesh.material)cloned.add(mesh.material);
      }
    }
    const captured=record;
    const lease:ArtLease={entries,lod,release:()=>{
      if(!this.leases.delete(lease))return;
      entries.dispose();
      for(const material of cloned)material.dispose(false,false);
      captured.users--;captured.used=performance.now();this.trim();
    }};
    this.leases.add(lease);this.trim();return lease;
  }
  private async load(path:string){
    try{
      const t=performance.now();
      register??=import('@babylonjs/loaders/glTF');await register;
      if(path.startsWith('astronaut-')){
        const {registerKtx}=await import('./ktx');
        registerKtx(this.scene.getEngine());
      }
      const result=await LoadAssetContainerAsync(artURL(path),this.scene,{pluginExtension:'.glb'});
      this.loadTime+=performance.now()-t;
      if(this.disposed){result.dispose();return null}
      return result;
    }catch{this.failed++;return null}
  }
  private trim(){
    if(this.models.size<=LIMIT)return;
    const idle=[...this.models].filter(([,value])=>value.users===0).sort((a,b)=>a[1].used-b[1].used);
    for(const [id,record] of idle){
      if(this.models.size<=LIMIT)break;
      this.models.delete(id);void record.load.then(container=>container?.dispose());
    }
  }
  stats(){return {cachedModels:this.models.size,activeAssets:this.leases.size,failed:this.failed,cacheHits:this.hits,
    loadMs:Math.round(this.loadTime),modelFileBytes:[...this.models.values()].reduce((n,e)=>n+e.bytes,0),
    uniqueModels:new Set([...this.models.values()].map(e=>e.asset)).size}}
  dispose(){
    this.disposed=true;this.lifetime.abort();
    for(const lease of this.leases)lease.release();
    for(const value of this.models.values())void value.load.then(container=>container?.dispose());
    this.models.clear();
  }
}
