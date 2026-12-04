export type Vec3 = [number, number, number];
export interface TerrainMode { direction: Vec3; phase: number; frequency: number; amplitude: number; }
interface TerrainPlain {angular_radius_rad:number;center_unit:Vec3;inner_fraction:number;strength:number;target_normalized_height:number}
interface TerrainRidge {amplitude_fraction:number;center_unit:Vec3;crest_frequency:number;crest_phase_rad:number;extent_rad:number;great_circle_normal_unit:Vec3;gully_depth_fraction:number;gully_frequency:number;gully_phase_rad:number;half_width_rad:number;profile_exponent:number}
interface TerrainFault {canyon_depth_fraction:number;center_unit:Vec3;extent_rad:number;great_circle_normal_unit:Vec3;half_width_rad:number;scarp_height_fraction:number}
interface RuggedMode {amplitude_fraction:number;direction:Vec3;frequency:number;phase:number}
export interface TerrainModel {
 geology_profile?:{condensed_ice_fraction:number;tide:{eta_max:number};indices:{fracture:number;ruggedness:number}};
 model?:string;base_scale?:number;plains?:TerrainPlain[];ridges?:TerrainRidge[];
 faults?:TerrainFault[]; basins?:{kind:string;center_unit:Vec3;width_rad:number;amplitude:number}[];rugged_modes?:RuggedMode[];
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
 if(['environment_morphology_proxy_v2','planetary_terrain_v3'].includes(m.model??'')||Number.isFinite(m.base_scale)){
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
  for(const basin of m.basins??[]){
   const u=Math.acos(clamp(dot(n,basin.center_unit)))/basin.width_rad;
   const shape=basin.kind==='crater'?.48*Math.exp(-Math.pow((u-1)/.22,2))-Math.exp(-Math.pow(u/.76,4)):
    (basin.kind==='glacial'?-1:1)*Math.exp(-u*u);
   height+=basin.amplitude*shape;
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
export function tileCover(direction: Vec3, level: number,nearRadius=4,outerDepth=3): CubeTile[] {
 const outerLevel=Math.max(0,level-outerDepth);
 const near=tileRing(cubeTileAt(direction,level),nearRadius);
 const selected=new Set(near.map(tileKey));
 const ancestors=new Set<string>();
 for(const tile of near)for(let parent=level-1;parent>=outerLevel;parent--){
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
 for(const tile of tileRing(cubeTileAt(direction,outerLevel),1))cover(tile);
 return result;
}
/** Refine both sides of nearby tile boundaries, including across cube faces. */
export function playerTileCover(direction:Vec3,level:number,outerDepth=3):CubeTile[] {
 const center=normalize(direction);
 const cover:CubeTile[]=[];
 let refinement=1.16;
 const focusKeys=new Set(Array.from({length:4},(_,depth)=>tileKey(cubeTileAt(center,level+depth))));
 function refine(tile:CubeTile){
  const distance=Math.hypot(...sub(center,tileNormal(tile,.5,.5)));
  const width=2/2**tile.level;
  if(tile.level<level||tile.level>=level+4||
    (distance>width*refinement&&!focusKeys.has(tileKey(tile)))){
   cover.push(tile);
   return;
  }
  for(let row=0;row<2;row++)for(let column=0;column<2;column++)refine({
   face:tile.face,level:tile.level+1,column:tile.column*2+column,row:tile.row*2+row,
  });
 }
 for(const [nearRadius,reach] of [[4,1.16],[3,1.16],[2,1.16],[2,.88],[2,.68],[2,.54]] as const){
  refinement=reach;
  cover.length=0;
  for(const tile of tileCover(direction,level,nearRadius,outerDepth))refine(tile);
  // Keep the background coverage while bounding the denser ring at cube seams.
  if(cover.length<=220)break;
 }
 return cover;
}
export function regionalDepth(clearanceM:number,radiusM:number,tileWidthM:number){
 const horizon=Math.sqrt(clearanceM*(2*radiusM+clearanceM));
 return Math.min(8,Math.max(3,Math.ceil(Math.log2(Math.max(1,1.4*horizon/tileWidthM)))));
}
export function tileResolution(distanceM:number,widthM:number):number{
 const distance=distanceM/widthM;
 if(distance<.70)return 32;
 if(distance<2.2)return 16;
 return 8;
}
const EDGE_SEGMENTS=8;
export function tileCoordinates(normal:Vec3,tile:CubeTile):[number,number]{
 const [x,y,z]=normal;
 const axes:readonly [number,number,number][]=[
   [-z,y,x],[z,y,-x],[x,-z,y],[x,z,-y],[x,y,z],[-x,y,-z],
 ];
 const [s,t,depth]=axes[tile.face]!;
 const size=2**tile.level;
 return [(1+s/depth)*size/2-tile.column,(1+t/depth)*size/2-tile.row];
}

/** Radial intersection with the same grid triangles submitted to WebGL. */
export function terrainGridHeight(
 normal:Vec3,tile:CubeTile,resolution:number,points:Float64Array,radius:number,
):number|null{
 const [u,v]=tileCoordinates(normal,tile);
 const x=Math.min(resolution-1,Math.max(0,Math.floor(u*resolution)));
 const y=Math.min(resolution-1,Math.max(0,Math.floor(v*resolution)));
 const stride=resolution+1;
 const reference=scale(normal,radius);
 const read=(i:number):Vec3=>[points[i*3]!,points[i*3+1]!,points[i*3+2]!];
 const sample=(a:Vec3,b:Vec3,c:Vec3)=>{
  const ab=sub(b,a),ac=sub(c,a),plane=cross(ab,ac),divisor=dot(plane,normal);
  if(Math.abs(divisor)<1e-14)return null;
  const h=dot(plane,sub(a,reference))/divisor;
  const hit=sub(add(reference,scale(normal,h)),a);
  const q=dot(cross(hit,ac),normal)/divisor,r=dot(cross(ab,hit),normal)/divisor;
  return q>=-1e-7&&r>=-1e-7&&q+r<=1+1e-7?h:null;
 };
 const cell=(col:number,row:number)=>{
  const a=row*stride+col;
  const top=read(a),right=read(a+1),bottom=read(a+stride),corner=read(a+stride+1);
  return sample(top,bottom,right)??sample(right,bottom,corner);
 };
 const height=cell(x,y);
 if(height!==null)return height;
 // Chord stitching can move the angular position of a shared vertex slightly.
 for(let row=Math.max(0,y-1);row<=Math.min(resolution-1,y+1);row++){
  for(let col=Math.max(0,x-1);col<=Math.min(resolution-1,x+1);col++){
   const next=cell(col,row);
   if(next!==null)return next;
  }
 }
 return null;
}
/** Pin LOD edges to the chords shared by all supported tessellations. */
export function tileSurfacePoint(
 tile:CubeTile,x:number,y:number,resolution:number,sample:(n:Vec3)=>Vec3,
):Vec3 {
 const vertical=x===0||x===resolution;
 const horizontal=y===0||y===resolution;
 const at=(u:number,v:number)=>sample(tileNormal(tile,u,v));
 const u=x/resolution,v=y/resolution;
 if(vertical===horizontal)return at(u,v);
 const offset=(vertical?v:u)*EDGE_SEGMENTS, edge=Math.min(EDGE_SEGMENTS-1,Math.floor(offset)), t=offset-edge;
 const a=vertical?at(u,edge/EDGE_SEGMENTS):at(edge/EDGE_SEGMENTS,v);
 if(t===0)return a;
 const b=vertical?at(u,(edge+1)/EDGE_SEGMENTS):at((edge+1)/EDGE_SEGMENTS,v);
 return add(scale(a,1-t),scale(b,t));
}


/** Map a descendant edge point to the neighbour's shared border segments. */
export function stitchTerrainEdge(normal:Vec3,neighbour:CubeTile,sample:(n:Vec3)=>Vec3):Vec3 {
 const [u,v]=tileCoordinates(normal,neighbour);
 const uDistance=Math.min(Math.abs(u),Math.abs(u-1));
 const vDistance=Math.min(Math.abs(v),Math.abs(v-1));
 const vertical=uDistance<vDistance;
 const border=Math.round(vertical?u:v);
 const offset=Math.max(0,Math.min(EDGE_SEGMENTS,(vertical?v:u)*EDGE_SEGMENTS));
 const start=Math.min(EDGE_SEGMENTS-1,Math.floor(offset));
 const at=(i:number)=>sample(tileNormal(neighbour,
   vertical?border:i/EDGE_SEGMENTS,vertical?i/EDGE_SEGMENTS:border));
 const weight=offset-start;
 return add(scale(at(start),1-weight),scale(at(start+1),weight));
}
