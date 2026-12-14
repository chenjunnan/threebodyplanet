import type {RockDistributionPrior} from '../world-contract';
import { cubeTileAt, dot, geodeticUnit, scale, sub, tileKey, tileNormal, tileRing, unitToGeodetic } from '../physics.ts';
import type { Site } from '../player-motion';
import { contentHash, geodesic } from '../expedition/poi.ts';

export const DETAIL_VERSION='p235-dressing-v2';
export interface Detail {id:string;asset:string;site:Site;scale:number;yaw:number}
export interface DetailInput {
  world:string;seed:number;radiusM:number;center:Site;quality:'high'|'medium'|'low';ice:boolean;
  melted?:boolean;coldRockPrior?:RockDistributionPrior;localWaterLevel?(site:Site):number|null;fracture?:number;protectedRoute:readonly Site[];elevation(site:Site):number;waterLevelM:number|null;
}
const SMALL=['gravel-sharp','gravel-coarse','stone-spall','stone-ledge'] as const;
const BOULDERS=['boulder-scarp','boulder-rounded','boulder-iron','boulder-scarp','boulder-rounded','boulder-slab'] as const;
const FORMATIONS=['spire-leaning','spire-mesa','cliff-terraced','cliff-split'] as const;
const OUTCROPS=['strata-fold','strata-grey','strata-fold','strata-rust'] as const;
export function bareRockCandidate(prior:RockDistributionPrior|undefined,hash:number){
  return !!prior&&hash%prior.ice_candidate_modulus!==prior.ice_candidate_remainder;
}
export function routeClear(point:Site,route:readonly Site[],radiusM:number,clearanceM:number){
  if(!route.length)return true;
  const p=geodeticUnit(point.latitude,point.longitude);
  let before=geodeticUnit(route[0]!.latitude,route[0]!.longitude);
  for(const site of route){
    const after=geodeticUnit(site.latitude,site.longitude),v=sub(after,before),d=sub(p,before);
    const length=dot(v,v),t=length>0?Math.min(1,Math.max(0,dot(d,v)/length)):0;
    if(Math.hypot(...sub(d,scale(v,t)))*radiusM<clearanceM)return false;
    before=after;
  }
  return true;
}
export function dressingLevel(radiusM:number){return Math.max(3,Math.min(22,Math.round(Math.log2(2*radiusM/14))))}
export function dressing(input:DetailInput):Detail[]{
  const {center,radiusM,quality}=input,level=dressingLevel(radiusM);
  const geology=input.fracture;
  const density=geology===undefined?1:1.6+2.6*geology;
  const max=Math.round((quality==='high'?(geology===undefined?122:258):quality==='medium'?(geology===undefined?50:72):18)*density);
  const extent=(quality==='high'?5:quality==='medium'?3:2)+(density>2?1:0);
  const around=cubeTileAt(geodeticUnit(center.latitude,center.longitude),level);
  const result:{detail:Detail;distance:number}[]=[];
  const stable=contentHash(`${DETAIL_VERSION}/${input.world}/${input.seed}`);
  for(const tile of tileRing(around,extent)){
    const key=tileKey(tile);
    // Group neighbouring cells into exposures and talus patches without a camera-relative seed.
    const patch=contentHash(`${stable}/patch/${tile.face}/${tile.column>>2}/${tile.row>>2}`)/0x100000000;
    let state=contentHash(`${stable}/${key}`);
    const next=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296};
    const candidates=(quality==='low'?1:2)+(geology===undefined?0:(quality==='high'?5:2)+Math.round(geology*4));
    for(let i=0;i<candidates;i++){
      const u=.12+.76*next(),v=.12+.76*next(), roll=next();
      const siteAt=(u:number,v:number)=>{
        const g=unitToGeodetic(tileNormal(tile,u,v));return {latitude:g.latitudeDeg,longitude:g.longitudeDeg};
      };
      const site=siteAt(u,v),distance=geodesic(center,site,radiusM).distanceM;
      const sizeRoll=next(),yaw=next()*Math.PI*2;
      if(distance>14*(extent+1)||roll<.10+patch*.20||(i===1&&patch>.64))continue;
      const h=input.elevation(site);
      if(!Number.isFinite(h)||(input.localWaterLevel?.(site)??input.waterLevelM??-Infinity)>h+.15)continue;
      const edge=siteAt(u+.10,v+.065),span=geodesic(site,edge,radiusM).distanceM;
      const slope=Math.abs(h-input.elevation(edge))/Math.max(.25,span);
      // Draw shapes separately so a new silhouette does not move existing dressing.
      const shape=contentHash(`${stable}/shape/${key}/${i}`);
      if(i>=2&&roll<.35-slope*.18-(geology??0)*.2)continue;
      const extra=i>=2&&roll<.80;
      const cluster=geology!==undefined&&patch<.40+geology*.24&&slope>.16&&i===0&&roll>.39;
      const bareRock=bareRockCandidate(input.coldRockPrior,shape);
      const formation=cluster&&(!input.ice||bareRock)&&!input.melted;
      const asset=formation?FORMATIONS[(slope>.43?2:0)+shape%2]!:
        extra&&(!input.ice||bareRock)&&!input.melted?
        SMALL[shape%SMALL.length]!:input.ice&&!bareRock&&roll>.38?(slope>.35?'ice-ridge':'ice-shard'):
        input.melted&&roll>.54?'stone-basalt':
        slope>.32&&roll>.50?(roll>.93?'spire-broken':OUTCROPS[shape%OUTCROPS.length]!):
        roll>.87?BOULDERS[shape%BOULDERS.length]!:
        SMALL[Math.min(3,Math.floor(roll*4))]!;
      const size=formation?.59+sizeRoll*.94:extra?.19+sizeRoll*.44:roll>.87?.82+sizeRoll*1.33:roll>.65?.55+sizeRoll*.49:.34+sizeRoll*.46;
      const large=asset.startsWith('spire')||asset.startsWith('strata')||asset.startsWith('boulder');
      if(!routeClear(site,input.protectedRoute,radiusM,formation?5.4*size+3.6:large?3.6+size:1.5))continue;
      result.push({detail:{id:`${key}/${i}`,asset,site,scale:size,yaw},distance});
    }
  }
  return result.sort((a,b)=>a.distance-b.distance||a.detail.id.localeCompare(b.detail.id)).slice(0,max).map(e=>e.detail);
}
