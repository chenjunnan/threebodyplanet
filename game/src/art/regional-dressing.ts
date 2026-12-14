import streaming from '../low_altitude_streaming.json';
import {cubeTileAt, dot, geodeticUnit, length, localFrame, sub, tileKey, tileNormal, tileRing, unitToGeodetic} from '../physics.ts';
import {contentHash} from '../expedition/poi.ts';
import {bareRockCandidate,routeClear, type Detail, type DetailInput} from './detail-positions.ts';

export function dressingRadii(clearance:number,quality:number){
 const knots=streaming.radius_knots,h=Math.max(0,Math.min(clearance,500));
 const upper=Math.max(1,knots.findIndex(point=>point.clearance_m>=h));
 const [a,b]=[knots[upper-1]!,knots[upper]!];
 const ratio=(h-a.clearance_m)/(b.clearance_m-a.clearance_m);
 const scale=quality<1?1.25:quality===1?1:quality<2?.65:.35;
 return (['large_m','medium_m','small_m','micro_m'] as const).map(
  key=>Math.round(scale*(a[key]+ratio*(b[key]-a[key]))),
 );
}

const assetsBySize=[
 ['cliff-terraced','cliff-split','spire-mesa','spire-leaning'],
 ['boulder-scarp','boulder-rounded','boulder-iron','strata-fold'],
 ['stone-spall','stone-ledge','stone-verge'],
 ['gravel-coarse','gravel-sharp'],
];

export interface RegionalView {yaw:number;fov:number;pixels:number;velocity:readonly [number,number]}

export function regionalDressing(input:DetailInput,quality:number,clearance:number,textureHash:string,view:RegionalView){
 const origin=geodeticUnit(input.center.latitude,input.center.longitude);
 const fracture=input.fracture;
 if(fracture===undefined||clearance>700)return [];
 const tiers=dressingRadii(clearance,quality);
 const frame=localFrame(input.center.latitude,input.center.longitude,input.radiusM,0);
 const [east,north]=view.velocity,flightSpeed=Math.hypot(east,north);
 const prefetch=Math.min(streaming.prefetch.max_extra_m,flightSpeed*streaming.prefetch.seconds_ahead);
 const pixelsPerRadian=view.pixels/(2*Math.tan(view.fov/2));
 const output:Detail[]=[];
 for(const [kind,target] of tiers.entries()){
  const tileMetres=[300,77,31,14][kind]!;
  if(target<tileMetres)continue;
  const level=Math.round(Math.log2(2*input.radiusM/tileMetres));
  const tileWidth=2*input.radiusM/2**level;
  const focus=cubeTileAt(origin,level),range=Math.ceil((target+Math.min(prefetch,target*.3))/tileWidth*1.12);
  const visible:{distance:number;detail:Detail}[]=[];
  const styles=assetsBySize[kind]!;
  for(const tile of tileRing(focus,range)){
   const key=tileKey(tile);
   const hash=contentHash(`${textureHash}/p237/${kind}/${key}/${input.seed}`);
   const seed=hash/0x100000000;
   const region=contentHash(`${input.seed}/${tile.face}/${tile.column>>2}/${tile.row>>2}`)/0x100000000;
   if(seed>.3+.38*fracture+.24*region)continue;
   const u=.15+.7*((hash>>>8)&255)/255,v=.15+.7*(hash&255)/255;
   const n=tileNormal(tile,u,v),distance=length(sub(n,origin))*input.radiusM;
   const tangent=sub(n,origin),relativeEast=dot(tangent,frame.east),relativeNorth=dot(tangent,frame.north);
   const heading=relativeEast*Math.sin(view.yaw)+relativeNorth*Math.cos(view.yaw);
   const ahead=relativeEast*east+relativeNorth*north>0;
   if(distance>target+(ahead?Math.min(prefetch,target*.3):0))continue;
   if(distance>180&&!ahead&&heading<-.34*length(tangent))continue;
   const geo=unitToGeodetic(n),site={latitude:geo.latitudeDeg,longitude:geo.longitudeDeg};
   const altitude=input.elevation(site);
   if(altitude<(input.localWaterLevel?.(site)??input.waterLevelM??-Infinity)+.4)continue;
   const n2=tileNormal(tile,u+.08,v+.05),q=unitToGeodetic(n2);
   const slope=Math.abs(altitude-input.elevation({latitude:q.latitudeDeg,longitude:q.longitudeDeg}))
    / (length(sub(n,n2))*input.radiusM);
   if(kind===0&&slope<.12&&region>.36+.35*fracture)continue;
   const sizeScale=[2.1,1.5,.8,.35][kind]!;
   const scale=sizeScale*(.72+1.2*((hash>>>16)&255)/255);
   const visibleSpan=scale*(kind===0?5:kind===1?1.8:.8);
   // Screen footprint has no effect on collision eligibility near the avatar.
   if(distance>120&&visibleSpan*pixelsPerRadian/Math.hypot(distance,clearance)
      <[1.5,2,2.5,3][kind]!)continue;
   if(!routeClear(site,input.protectedRoute,input.radiusM,kind===0?7+scale*5:4+scale))continue;
   const iceCover=input.ice&&!bareRockCandidate(input.coldRockPrior,hash);
   const asset=iceCover?(kind===0?'ice-ridge':'ice-shard'):
    input.melted&&kind>0?'stone-basalt':styles[(hash>>>24)%styles.length]!;
   visible.push({distance,detail:{id:`regional/${kind}/${key}`,asset,site,scale,yaw:seed*Math.PI*2}});
  }
  const cap=quality<1?176:quality===1?136:quality<2?76:32;
  output.push(...visible.sort((a,b)=>a.distance-b.distance).slice(0,cap).map(p=>p.detail));
 }
 return output;
}
