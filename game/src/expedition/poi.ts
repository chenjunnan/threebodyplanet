import { geodeticUnit } from '../physics.ts';
import { moveOnSurface, type Site } from '../player-motion.ts';
import { BASE } from './chapter-one.ts';

export const CONTENT_VERSION='p23-poi-v1';
export type PoiKind='BASE'|'MINERAL'|'LANDFORM'|'RELIC'|'ANOMALY'|'MARKER';
export interface Poi {
  id:string; key:string; kind:PoiKind; site:Site; elevationM:number; appearance:string;
  scanId:string; quest:string|null; title:string; description:string; rarity:'常见'|'少见'|'稀有';
  map:'ALWAYS'|'DISCOVERED'; rangeM:number; durationS:number; access:'GROUND'|'FLOATING_STATION'|'BASE_RELAY';
}
export interface ContentSource { worldId:string; sourceHash:string; seed:number }
export interface TerrainQuery { radiusM:number; waterLevelM:number|null; height(site:Site):number }
const RAD=Math.PI/180;
export function geodesic(from:Site,to:Site,radiusM:number){
  const a=from.latitude*RAD,b=to.latitude*RAD,delta=(to.longitude-from.longitude)*RAD;
  const h=Math.sin((b-a)*.5)**2+Math.cos(a)*Math.cos(b)*Math.sin(delta*.5)**2;
  return {distanceM:2*radiusM*Math.asin(Math.sqrt(Math.min(1,Math.max(0,h)))),
    bearingDeg:(Math.atan2(Math.sin(delta)*Math.cos(b),Math.cos(a)*Math.sin(b)-
      Math.sin(a)*Math.cos(b)*Math.cos(delta))/RAD+360)%360};
}
export function contentHash(value:string){
  let state=2166136261;
  for(let i=0;i<value.length;i++)state=Math.imul(state^value.charCodeAt(i),16777619);
  return state>>>0;
}
const DESIGNS=[
  {key:'mineral',kind:'MINERAL',min:45,max:95,turn:-.25,quest:'survey',variants:[
    ['暮光晶簇','晶体模型在低角度星光下闪烁。扫描可记录一份虚构的能谱样本。','crystal','稀有'],
    ['镜铁矿脉','深色矿脉夹着金属状反光颗粒。扫描可记录一份虚构的金属样本。','metal','少见'],
    ['地热结晶','淡橙色结晶沿裂纹聚集。扫描可记录一份虚构的热区晶体样本。','ember','少见'],
  ]},
  {key:'landform',kind:'LANDFORM',min:175,max:335,turn:.18,quest:'survey',variants:[
    ['地貌测绘站','测绘框沿当地地形布放。扫描记录站点高程和归档环境。','survey-frame','常见'],
    ['等高线参考点','对照周围坡度和海拔，建立第一份地貌横断面参考。','survey-frame','常见'],
  ]},
  {key:'relic',kind:'RELIC',min:460,max:720,turn:-.26,quest:'survey',variants:[
    ['失联探测器','旧探测器停止播报，仍可读取一段虚构的识别数据。','probe','稀有'],
    ['废弃通信单元','定向天线已停转，扫描器可以解出一段虚构的状态记录。','antenna','少见'],
  ]},
  {key:'sky',kind:'ANOMALY',min:630,max:860,turn:.30,quest:'sky',variants:[
    ['三恒星观测站','记录归档时刻可见的星盘与遮挡情形。可用时间轴比较各时刻。','sky-ring','少见'],
  ]},
  {key:'frontier',kind:'ANOMALY',min:860,max:1120,turn:.15,quest:'frontier',variants:[
    ['边缘测区发射源','扫描虚构信号源，并补充本站的归档天气读数。','relay','稀有'],
    ['边缘测区风标','扫描风标，记录当前归档风场。信标设计属于游戏设定。','relay','少见'],
  ]},
] as const;

export function generatePois(source:ContentSource,terrain:TerrainQuery):Poi[]{
  const serial=contentHash(`${CONTENT_VERSION}:${source.worldId}:${source.sourceHash}:${source.seed}`);
  let seed=serial;
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296};
  const region=serial.toString(16).padStart(8,'0');
  const origin={latitude:0,longitude:0};
  const r=terrain.radiusM;
  const offset=(site:Site,distance:number,angle:number)=>moveOnSurface(site,
    Math.sin(angle)*distance,Math.cos(angle)*distance,r);
  const alt=(site:Site,float:boolean)=> Math.max(terrain.height(site),float?(terrain.waterLevelM??-Infinity):-Infinity);
  const depth=(site:Site)=>(terrain.waterLevelM??-Infinity)-terrain.height(site);
  const route=(from:Site,to:Site,float:boolean)=>{
    const {distanceM,bearingDeg}=geodesic(from,to,r), n=Math.max(1,Math.ceil(distanceM/10));
    let previous=alt(from,float);
    for(let i=1;i<=n;i++){
      const point=offset(from,distanceM*i/n,bearingDeg*RAD), height=alt(point,float);
      if(!Number.isFinite(height)||(!float&&depth(point)>.3)||
        Math.abs(height-previous)>distanceM/n*.72+.10)return false;
      previous=height;
    }
    return [0,Math.PI/2,Math.PI,3*Math.PI/2].every(angle=>{
      const near=offset(to,1,angle);
      return (float||depth(near)<=.3)&&Math.abs(alt(near,float)-previous)<.72;
    });
  };
  const landingCandidates=[moveOnSurface(origin,2.1,3.2,r),...Array.from({length:8},(_,i)=>
    offset(origin,3,i*Math.PI/4))];
  const dryLanding=landingCandidates.find(point=>route(origin,point,false));
  const waterLanding=terrain.waterLevelM===null||dryLanding?undefined:
    landingCandidates.find(point=>route(origin,point,true));
  const first=dryLanding??waterLanding??origin;
  const base:Poi={id:`${region}:${BASE}`,key:BASE,kind:'BASE',site:first,elevationM:terrain.height(first),
    appearance:'beacon',scanId:'landing-uplink',quest:'landing',title:'着陆信标',description:'登陆舱的短距离通信与勘察报告提交点。',
    rarity:'常见',map:'ALWAYS',rangeM:5,durationS:1.05,
    access:dryLanding?'GROUND':waterLanding?'FLOATING_STATION':'BASE_RELAY'};
  const result:Poi[]=[base];
  const direction=random()*Math.PI*2;
  let previous=first;
  for(const design of DESIGNS){
    const variant=design.variants[Math.floor(random()*design.variants.length)]!;
    const bearing=direction+design.turn;
    // Use the chapter landing site for all position seeds. Never seed from a restored player position.
    const probes=Array.from({length:18},(_,i)=>({
      site:offset(first,i<12?design.min+(design.max-design.min)*random():20+random()*135,
        bearing+(i===0?0:(i%2===0?1:-1)*Math.ceil(i/2)*.42)), relaxed:i>=12,
    }));
    let site=first,access:Poi['access']='BASE_RELAY';
    for(const float of [false,true]){
      const candidate=probes.find(({site:point,relaxed})=>
        result.every(p=>geodesic(p.site,point,r).distanceM>(relaxed?12:24))&&
        route(previous,point,float)&&route(first,point,float));
      if(!candidate)continue;
      site=candidate.site;access=float?'FLOATING_STATION':'GROUND';break;
    }
    if(access!=='BASE_RELAY')previous=site;
    result.push({id:`${region}:${design.key}`,key:design.key,kind:design.kind,site,elevationM:terrain.height(site),
      appearance:variant[2],scanId:variant[2]+'-record',quest:design.quest,title:variant[0],description:variant[1],
      rarity:variant[3],map:'DISCOVERED',rangeM:5,durationS:design.kind==='ANOMALY'?2.1:1.55,access});
  }
  return result;
}

export class PoiIndex {
  private readonly cells=new Map<string,Poi[]>();
  private readonly radiusM:number;
  constructor(radiusM:number,pois:readonly Poi[]){this.radiusM=radiusM;for(const p of pois)this.add(p)}
  private coords(site:Site){return geodeticUnit(site.latitude,site.longitude).map(value=>Math.floor(value*this.radiusM/256))}
  add(poi:Poi){
    const key=this.coords(poi.site).join('/'),bucket=this.cells.get(key)??[];
    if(!bucket.length)this.cells.set(key,bucket);
    bucket.push(poi);
  }
  near(site:Site,limitM:number){
    const [x,y,z]=this.coords(site),span=Math.ceil(limitM/256), result:Poi[]=[];
    for(let i=-span;i<=span;i++)for(let j=-span;j<=span;j++)for(let k=-span;k<=span;k++){
      const cell=this.cells.get(`${x!+i}/${y!+j}/${z!+k}`);
      if(cell)for(const p of cell)if(geodesic(site,p.site,this.radiusM).distanceM<=limitM)result.push(p);
    }
    return result;
  }
}
