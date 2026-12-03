export type Vec3 = [number, number, number];
export interface TerrainMode { direction: Vec3; phase: number; frequency: number; amplitude: number; }
interface TerrainPlain {angular_radius_rad:number;center_unit:Vec3;inner_fraction:number;strength:number;target_normalized_height:number}
interface TerrainRidge {amplitude_fraction:number;center_unit:Vec3;crest_frequency:number;crest_phase_rad:number;extent_rad:number;great_circle_normal_unit:Vec3;gully_depth_fraction:number;gully_frequency:number;gully_phase_rad:number;half_width_rad:number;profile_exponent:number}
interface TerrainFault {canyon_depth_fraction:number;center_unit:Vec3;extent_rad:number;great_circle_normal_unit:Vec3;half_width_rad:number;scarp_height_fraction:number}
interface RuggedMode {amplitude_fraction:number;direction:Vec3;frequency:number;phase:number}
export interface TerrainModel {
 model?:string;base_scale?:number;plains?:TerrainPlain[];ridges?:TerrainRidge[];
 faults?:TerrainFault[];rugged_modes?:RuggedMode[];
 continent_scale?:number;mountain_strength?:number;fault_strength?:number;
 canyon_strength?:number;plain_fraction?:number;ridge_directions?:Vec3[];
 fault_normals?:Vec3[];
}
export const dot=(a:Vec3,b:Vec3)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
export const length=(a:Vec3)=>Math.hypot(...a);
export const normalize=(a:Vec3):Vec3=>{const n=length(a);return[a[0]/n,a[1]/n,a[2]/n]};
export const cross=(a:Vec3,b:Vec3):Vec3=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
export const add=(a:Vec3,b:Vec3):Vec3=>[a[0]+b[0],a[1]+b[1],a[2]+b[2]];
export const sub=(a:Vec3,b:Vec3):Vec3=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
export const scale=(a:Vec3,s:number):Vec3=>[a[0]*s,a[1]*s,a[2]*s];
export function geodeticUnit(latD:number,lonD:number):Vec3{const a=latD*Math.PI/180,b=lonD*Math.PI/180;return[Math.cos(a)*Math.cos(b),Math.cos(a)*Math.sin(b),Math.sin(a)]}
export function wrapLongitudeDeg(degrees: number): number {
 return ((degrees % 360 + 540) % 360) - 180;
}
export function unitToGeodetic(v:Vec3){const n=normalize(v);return{latitudeDeg:Math.asin(n[2])*180/Math.PI,longitudeDeg:Math.atan2(n[1],n[0])*180/Math.PI}}
// Exact port of the archived continuous spherical terrain contract.
export function terrainHeight(n0:Vec3,modes:TerrainMode[],m:TerrainModel,relief:number,exponent:number):number{
 const n=normalize(n0);let base=0;for(const x of modes)base+=x.amplitude*Math.sin(x.frequency*dot(n,x.direction)+x.phase);
 const shaped=Math.sign(base)*Math.pow(Math.abs(base),exponent);
 if(m.model==='environment_morphology_proxy_v2'||Number.isFinite(m.base_scale)){
  if(!Number.isFinite(m.base_scale))throw Error('invalid terrain morphology base scale');
  let height=(m.base_scale as number)*shaped;
  for(const mode of m.rugged_modes??[])height+=mode.amplitude_fraction*Math.sin(dot(n,mode.direction)*mode.frequency+mode.phase);
  for(const plain of m.plains??[]){
   const angle=Math.acos(clamp(dot(n,plain.center_unit))),radius=plain.angular_radius_rad,inner=radius*plain.inner_fraction;
   let weight=Math.max(0,Math.min(1,(radius-angle)/(radius-inner)));
   weight=weight*weight*(3-2*weight)*plain.strength;
   height=height*(1-weight)+plain.target_normalized_height*weight;
  }
  for(const ridge of m.ridges??[]){
   const signed=Math.asin(clamp(dot(n,ridge.great_circle_normal_unit))),along=Math.acos(clamp(dot(n,ridge.center_unit)));
   const localization=Math.exp(-Math.pow(along/ridge.extent_rad,4)),crestWave=.5+.5*Math.sin(along*ridge.crest_frequency+ridge.crest_phase_rad);
   const crest=.48+.52*Math.pow(Math.max(0,crestWave),.32),profile=Math.exp(-Math.pow(Math.abs(signed)/ridge.half_width_rad,ridge.profile_exponent));
   const gullies=ridge.gully_depth_fraction*Math.pow(Math.max(0,Math.sin(along*ridge.gully_frequency+ridge.gully_phase_rad)),3);
   height+=localization*profile*(ridge.amplitude_fraction*crest-gullies);
  }
  for(const fault of m.faults??[]){
   const signed=Math.asin(clamp(dot(n,fault.great_circle_normal_unit))),along=Math.acos(clamp(dot(n,fault.center_unit)));
   const localization=Math.exp(-Math.pow(along/fault.extent_rad,4)),width=fault.half_width_rad;
   height+=localization*(fault.scarp_height_fraction*Math.tanh(signed/(width*.38))-fault.canyon_depth_fraction*Math.exp(-Math.pow(signed/width,2)));
  }
  const result=Math.max(-1,Math.min(1,height))*relief;
  if(!Number.isFinite(result))throw Error('non-finite terrain morphology result');
  return result;
 }
 const ridgeValue=(m.ridge_directions??[]).reduce((s,r)=>s+Math.pow(1-Math.abs(dot(n,r)),5),0);
 const faultValue=(m.fault_normals??[]).reduce((s,f)=>s+Math.exp(-Math.pow(dot(n,f)/.025,2)),0);
 const canyonValue=(m.fault_normals??[]).reduce((s,f)=>s+Math.exp(-Math.pow(dot(n,f)/.010,2)),0);
 if(![m.continent_scale,m.mountain_strength,m.fault_strength,m.canyon_strength].every(Number.isFinite))throw Error('unsupported terrain model');
 const raw=shaped*(m.continent_scale as number)+ridgeValue*(m.mountain_strength as number)+faultValue*(m.fault_strength as number)-canyonValue*(m.canyon_strength as number);
 return Math.max(-1.25,Math.min(1.25,raw))*relief;
}
const clamp=(value:number)=>Math.max(-1,Math.min(1,value));
export interface LocalFrame{up:Vec3;east:Vec3;north:Vec3;originEcef:Vec3}
export function localFrame(lat:number,lon:number,r:number,h:number):LocalFrame{const up=geodeticUnit(lat,lon);let east=cross([0,0,1],up);if(length(east)<1e-9)east=[0,1,0];east=normalize(east);return{up,east,north:normalize(cross(up,east)),originEcef:scale(up,r+h)}}
export function localToEcef(f:LocalFrame,e:number,u:number,n:number):Vec3{return add(f.originEcef,add(scale(f.east,e),add(scale(f.up,u),scale(f.north,n))))}
export function ecefToLocal(f:LocalFrame,p:Vec3):Vec3{const d=sub(p,f.originEcef);return[dot(d,f.east),dot(d,f.up),dot(d,f.north)]}
export function stellarAngularRadius(r:number,d:number){if(!(r>0&&d>=r))throw Error('invalid stellar geometry');return Math.asin(r/d)}
export function rotateAroundAxis(v:Vec3,a0:Vec3,q:number):Vec3{const a=normalize(a0),c=Math.cos(q),s=Math.sin(q);return add(add(scale(v,c),scale(cross(a,v),s)),scale(a,dot(a,v)*(1-c)))}
export function planetSurfaceBasis(axis0:Vec3,latDeg:number,lonDeg:number,angle:number){
 const axis=normalize(axis0),reference:Vec3=Math.abs(axis[0])<.9?[1,0,0]:[0,1,0];
 const e0=normalize(sub(reference,scale(axis,dot(reference,axis)))),e1=cross(axis,e0);
 const lat=latDeg*Math.PI/180,lon=lonDeg*Math.PI/180+angle;
 const radial=add(scale(e0,Math.cos(lon)),scale(e1,Math.sin(lon)));
 const up=normalize(add(scale(radial,Math.cos(lat)),scale(axis,Math.sin(lat))));
 const east=normalize(add(scale(e0,-Math.sin(lon)),scale(e1,Math.cos(lon))));
 return{up,east,north:normalize(cross(up,east))};
}
export function floatingOriginRequired(eastM:number,northM:number,thresholdM=1500):boolean{
 return Math.hypot(eastM,northM)>thresholdM;
}

export interface CubeTile { face: number; level: number; column: number; row: number }
export const tileKey = (tile: CubeTile) => [tile.face, tile.level, tile.column, tile.row].join('/');
export function cubeNormal(face: number, u: number, v: number): Vec3 {
 const directions: Vec3[] = [[1,v,-u],[-1,v,u],[u,1,-v],[u,-1,v],[u,v,1],[-u,v,-1]];
 return normalize(directions[face]!);
}
export function cubeTileAt(normal: Vec3, level: number): CubeTile {
 const [x,y,z]=normal, ax=Math.abs(x), ay=Math.abs(y), az=Math.abs(z);
 let face:number,u:number,v:number;
 if(ax>=ay&&ax>=az){face=x>=0?0:1;u=(x>=0?-z:z)/ax;v=y/ax}
 else if(ay>=az){face=y>=0?2:3;u=x/ay;v=(y>=0?-z:z)/ay}
 else{face=z>=0?4:5;u=(z>=0?x:-x)/az;v=y/az}
 const n=2**level, cell=(q:number)=>Math.max(0,Math.min(n-1,Math.floor((q+1)*n/2)));
 return {face, level, column:cell(u), row:cell(v)};
}
export function tileNormal(tile: CubeTile, x: number, y: number): Vec3 {
 const n=2**tile.level;
 return cubeNormal(tile.face,2*(tile.column+x)/n-1,2*(tile.row+y)/n-1);
}
export function tileRing(center: CubeTile, radius: number): CubeTile[] {
 const result=new Map<string,CubeTile>();
 for(let y=-radius;y<=radius;y++)for(let x=-radius;x<=radius;x++){
  const tile=cubeTileAt(tileNormal(center,x+.5,y+.5),center.level);
  result.set(tileKey(tile),tile);
 }
 return [...result.values()];
}
export function tileCover(direction: Vec3, level: number): CubeTile[] {
 const near=tileRing(cubeTileAt(direction,level),4);
 const selected=new Set(near.map(tileKey));
 const ancestors=new Set<string>();
 for(const tile of near)for(let parent=level-1;parent>=level-3;parent--){
  const factor=2**(level-parent);
  ancestors.add(tileKey({
   face:tile.face,level:parent,column:Math.floor(tile.column/factor),row:Math.floor(tile.row/factor),
  }));
 }
 const result=[...near];
 function cover(tile: CubeTile) {
  const key=tileKey(tile);
  if(selected.has(key))return;
  if(!ancestors.has(key)){result.push(tile);return}
  for(let y=0;y<2;y++)for(let x=0;x<2;x++)cover({
   face:tile.face,level:tile.level+1,column:tile.column*2+x,row:tile.row*2+y,
  });
 }
 for(const tile of tileRing(cubeTileAt(direction,level-3),1))cover(tile);
 return result;
}
/** Subdivide the player's tile near the surface and retain its siblings. */
export function playerTileCover(direction:Vec3,level:number):CubeTile[] {
 const focus=cubeTileAt(direction,level),focusKey=tileKey(focus);
 const cover=tileCover(direction,level).filter(tile=>tileKey(tile)!==focusKey);
 let parent=focus;
 for(let depth=1;depth<=3;depth++){
  const next=cubeTileAt(direction,level+depth),nextKey=tileKey(next);
  for(let row=0;row<2;row++)for(let column=0;column<2;column++){
   const child={face:parent.face,level:parent.level+1,
    column:parent.column*2+column,row:parent.row*2+row};
   if(depth===3||tileKey(child)!==nextKey)cover.push(child);
  }
  parent=next;
 }
 return cover;
}
export function tileResolution(distanceM: number, widthM: number, quality: number): number {
 const distance=distanceM/widthM;
 if(distance<.95) return quality===2?16:quality===1?32:24;
 if(distance<2.2) return quality===1?16:8;
 return distance<4.2&&quality!==2?8:4;
}
/** Pin LOD edges to the chords shared by all 4-multiple tessellations. */
export function tileSurfacePoint(
 tile:CubeTile,x:number,y:number,resolution:number,sample:(n:Vec3)=>Vec3,
):Vec3 {
 const vertical=x===0||x===resolution;
 const horizontal=y===0||y===resolution;
 const at=(u:number,v:number)=>sample(tileNormal(tile,u,v));
 const u=x/resolution,v=y/resolution;
 if(vertical===horizontal)return at(u,v);
 const offset=(vertical?v:u)*4, edge=Math.min(3,Math.floor(offset)), t=offset-edge;
 const a=vertical?at(u,edge/4):at(edge/4,v);
 if(t===0)return a;
 const b=vertical?at(u,(edge+1)/4):at((edge+1)/4,v);
 return add(scale(a,1-t),scale(b,t));
}


/** Map a descendant edge point to the neighbour's four-segment border. */
export function stitchTerrainEdge(normal:Vec3,neighbour:CubeTile,sample:(n:Vec3)=>Vec3):Vec3 {
 const [x,y,z]=normal;
 const axes:readonly [number,number,number][]=[
   [-z,y,x],[z,y,-x],[x,-z,y],[x,z,-y],[x,y,z],[-x,y,-z],
 ];
 const [s,t,depth]=axes[neighbour.face]!;
 const size=2**neighbour.level;
 const u=(1+s/depth)*size/2-neighbour.column;
 const v=(1+t/depth)*size/2-neighbour.row;
 const uDistance=Math.min(Math.abs(u),Math.abs(u-1));
 const vDistance=Math.min(Math.abs(v),Math.abs(v-1));
 const vertical=uDistance<vDistance;
 const border=Math.round(vertical?u:v);
 const offset=Math.max(0,Math.min(4,(vertical?v:u)*4));
 const start=Math.min(3,Math.floor(offset));
 const at=(i:number)=>sample(tileNormal(neighbour,vertical?border:i/4,vertical?i/4:border));
 const weight=offset-start;
 return add(scale(at(start),1-weight),scale(at(start+1),weight));
}
