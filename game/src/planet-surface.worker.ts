import {basinLevelAt} from './closed-water-basin';
import type {Scenario} from './api';
import {cross, dot, geodeticUnit, normalize, scale, sub, terrainHeight, tileNormal, type Vec3} from './physics';
import {surfacePalette} from './surface-material';

const worker = self as unknown as {onmessage: ((event: MessageEvent<{scenario:Scenario; quality:number; maxTextureSize:number}>) => void)|null; postMessage(data: unknown, transfer: Transferable[]): void};

function regionalNoise(x:number,y:number,z:number){
 const a=Math.floor(x),b=Math.floor(y),c=Math.floor(z);
 const smooth=(n:number)=>n*n*(3-2*n);
 const u=smooth(x-a), v=smooth(y-b), w=smooth(z-c);
 const hash=(i:number,j:number,k:number)=>{
  const h=Math.imul(i,374761393)^Math.imul(j,668265263)^Math.imul(k,1511194757);
  return (Math.imul(h^(h>>>13),1274126177)>>>0)/4294967296;
 };
 const mix=(x0:number,x1:number,t:number)=>x0+(x1-x0)*t;
 return mix(
  mix(mix(hash(a,b,c),hash(a+1,b,c),u),mix(hash(a,b+1,c),hash(a+1,b+1,c),u),v),
  mix(mix(hash(a,b,c+1),hash(a+1,b,c+1),u),mix(hash(a,b+1,c+1),hash(a+1,b+1,c+1),u),v),w);
}

worker.onmessage = ({data}: MessageEvent<{scenario:Scenario; quality:number; maxTextureSize:number}>) => {
 const {scenario:sc,quality}=data;
 const width=Math.min(data.maxTextureSize,quality<1?3072:quality===1?2048:quality<2?1024:512);
 const height=width/2;
 const resolution=quality<1?80:quality===1?56:quality<2?32:20;
 const relief=sc.parameters.relief_m;
 const ice=sc.terrain_model.geology_profile?.condensed_ice_fraction??0;
 const mineral=surfacePalette({
  liquidWater:0,ice:0,magma:0,temperatureK:null,temperatureQuality:'UNAVAILABLE',uncertain:true,
 },sc.environment_material_profile).diffuse;
 const heights=new Float32Array(width*height);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const unit=geodeticUnit(90-(y+.5)*180/height,(x+.5)*360/width-180);
  heights[y*width+x]=terrainHeight(unit,sc.terrain_modes,sc.terrain_model,
   relief,sc.parameters.terrain_shape_exponent);
 }
 const pixels=new Uint8Array(width*height*4), waterMask=new Uint8Array(width*height*4);
 const hasWater=sc.has_surface_water===true||sc.water_surface_visible===true;
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const i=y*width+x, h=heights[i]!, latitude=90-(y+.5)*180/height;
  const east=heights[y*width+(x+1)%width]!-heights[y*width+(x+width-1)%width]!;
  const north=heights[Math.max(0,y-1)*width+x]!-heights[Math.min(height-1,y+1)*width+x]!;
  const slope=Math.hypot(east/Math.max(.1,Math.cos(latitude*Math.PI/180)),north)*height/(2*Math.PI*sc.radius_m);
  const basin=basinLevelAt(sc.closed_water_basin,latitude,(x+.5)*360/width-180);
  const waterLevel=basin??sc.sea_level_m;
  const elevation=(h-waterLevel)/Math.max(1,relief);
  const unit=geodeticUnit(latitude,(x+.5)*360/width-180);
  const mottling=regionalNoise(unit[0]*18,unit[1]*18,unit[2]*18)*.84+
   regionalNoise(unit[0]*62+31,unit[1]*62-43,unit[2]*62+13)*.46-.65;
  const lithology=regionalNoise(19*unit[0]+92,19*unit[1]-31,19*unit[2]+63);
  const reflectance=.94+.21*Math.tanh(elevation*4)+.33*mottling-.35*Math.min(1,slope*8);
  const depth=Math.max(0,Math.min(1,-elevation*13));
  // Ice distribution is a color proxy using the archived bulk ice inventory.
  const frost=Math.max(0,Math.min(.93,ice*(.32+.75*Math.abs(unit[2])**4+.32*Math.max(0,elevation))));
  const land=mineral.map((c,k)=>{
   const tint=[.12+(lithology-.5)*.15,.12+(lithology-.5)*.05,.13-(lithology-.5)*.06][k]!;
   return (tint+.88*c)*reflectance*(1-frost)+[.76,.81,.85][k]!*frost;
  });
  const sea=[.12-.08*depth,.33-.23*depth,.42-.23*depth].map((c,k)=>
   c*(1-frost)+[.75,.84,.90][k]!*frost);
  const blend=basin!==null?Number(h<basin):hasWater?
   Math.max(0,Math.min(1,.5-(h-waterLevel)/Math.max(1,relief*.002))):0;
  for(let k=0;k<3;k++) pixels[i*4+k]=Math.round(255*Math.max(0,Math.min(1,land[k]!*(1-blend)+sea[k]!*blend)));
  pixels[i*4+3]=255;
  // Babylon's StandardMaterial reads the specular texture as the actual
  // specular color. Store physical-looking display reflectance in the mask.
  const spec=Math.round(blend*(1-frost)*25);
  waterMask.set([spec,spec,spec,255],i*4);
 }
 const patches=[];
 const transfers:Transferable[]=[pixels.buffer,waterMask.buffer];
 const metresPerUnit=sc.radius_m/160;
 const point=(unit:Vec3)=>{
  const ground=terrainHeight(unit,sc.terrain_modes,sc.terrain_model,
   relief,sc.parameters.terrain_shape_exponent);
  const lake=sc.closed_water_basin?basinLevelAt(sc.closed_water_basin,
   Math.asin(unit[2])*180/Math.PI,Math.atan2(unit[1],unit[0])*180/Math.PI):null;
  const level=lake??(hasWater?sc.sea_level_m:ground);
  return scale(unit,(sc.radius_m+Math.max(ground,level))/metresPerUnit);
 };
 for(let face=0;face<6;face++)for(let row=0;row<4;row++)for(let column=0;column<4;column++){
  const tile={face,level:2,row,column},stride=resolution+1;
  const center=tileNormal(tile,.5,.5),centerU=.5+Math.atan2(center[1],center[0])/(2*Math.PI);
  const positions=new Float32Array(stride*stride*3),uv=new Float32Array(stride*stride*2);
  const normals=new Float32Array(positions.length);
  const points:Vec3[]=[];
  for(let y=0;y<=resolution;y++)for(let x=0;x<=resolution;x++){
   const unit=tileNormal(tile,x/resolution,y/resolution);
   points.push(point(unit));
   let u=.5+Math.atan2(unit[1],unit[0])/(2*Math.PI);
   u-=Math.round(u-centerU);
   if(Math.abs(unit[2])>.9999999)u=centerU;
   uv.set([u,.5-Math.asin(unit[2])/Math.PI],(y*stride+x)*2);
  }
  let error=0;
  for(let y=0;y<=resolution;y++)for(let x=0;x<=resolution;x++){
   const i=y*stride+x;
   const unit=tileNormal(tile,x/resolution,y/resolution);
   const edge=x===0||x===resolution||y===0||y===resolution;
   let position=points[i]!,normal:Vec3;
   if(edge){
    // Snap odd boundary samples to their shared coarse chord on both faces.
    if(x%2)position=scale(sub(points[i-1]!,scale(points[i+1]!,-1)),.5);
    if(y%2)position=scale(sub(points[i-stride]!,scale(points[i+stride]!,-1)),.5);
    const e=normalize(cross(Math.abs(unit[2])>.99?[0,1,0]:[0,0,1],unit));
    const n=cross(unit,e),d=1/(8*resolution);
    const offset=(axis:Vec3,direction:number)=>point(normalize(sub(unit,scale(axis,-d*direction))));
    normal=normalize(cross(sub(offset(e,1),offset(e,-1)),sub(offset(n,1),offset(n,-1))));
   }else {
    const du=sub(points[i+1]!,points[i-1]!),dv=sub(points[i+stride]!,points[i-stride]!);
    normal=normalize(cross(du,dv));
    if(dot(normal,unit)<0)normal=scale(normal,-1);
    if(x%2)error=Math.max(error,Math.abs(dot(sub(position,
     scale(sub(points[i-1]!,scale(points[i+1]!,-1)),.5)),unit))*metresPerUnit);
    if(y%2)error=Math.max(error,Math.abs(dot(sub(position,
     scale(sub(points[i-stride]!,scale(points[i+stride]!,-1)),.5)),unit))*metresPerUnit);
   }
   positions.set([position[0],position[2],position[1]],i*3);
   normals.set([normal[0],normal[2],normal[1]],i*3);
  }
  const orientation=dot(center,cross(sub(points[1]!,points[0]!),sub(points[stride]!,points[0]!)));
  const grid=(step:number)=>{
   const indices=new Uint16Array((resolution/step)**2*6);
   let cursor=0;
   for(let y=0;y<resolution;y+=step)for(let x=0;x<resolution;x+=step){
    const i=y*stride+x,b=i+step*stride,c=i+step,d=b+step;
    indices.set(orientation>0?[i,c,b,c,d,b]:[i,b,c,c,b,d],cursor);
    cursor+=6;
   }
   return indices;
  };
  const indices=grid(1),coarse=grid(2);
  patches.push({center, error, positions,normals,uv,indices,coarse});
  transfers.push(positions.buffer,normals.buffer,uv.buffer,indices.buffer,coarse.buffer);
 }
 worker.postMessage({width,height,pixels,waterMask,patches},transfers);
};
