import type {Scenario} from './api';
import {geodeticUnit, terrainHeight} from './physics';
import {surfacePalette} from './surface-material';

const worker = self as unknown as {onmessage: ((event: MessageEvent<{scenario:Scenario; quality:number}>) => void)|null; postMessage(data: unknown, transfer: Transferable[]): void};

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

worker.onmessage = ({data}: MessageEvent<{scenario:Scenario; quality:number}>) => {
 const {scenario:sc,quality}=data;
 const width=quality<1?2048:quality===1?1024:quality<2?512:256, height=width/2;
 const columns=quality<1?512:quality===1?384:quality<2?256:160, rows=columns/2;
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
 const pixels=new Uint8Array(width*height*4);
 const hasWater=sc.has_surface_water===true||sc.water_surface_visible===true;
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const i=y*width+x, h=heights[i]!, latitude=90-(y+.5)*180/height;
  const east=heights[y*width+(x+1)%width]!-heights[y*width+(x+width-1)%width]!;
  const north=heights[Math.max(0,y-1)*width+x]!-heights[Math.min(height-1,y+1)*width+x]!;
  const slope=Math.hypot(east/Math.max(.1,Math.cos(latitude*Math.PI/180)),north)*height/(2*Math.PI*sc.radius_m);
  const elevation=(h-sc.sea_level_m)/Math.max(1,relief);
  const unit=geodeticUnit(latitude,(x+.5)*360/width-180);
  const mottling=regionalNoise(unit[0]*18,unit[1]*18,unit[2]*18)*.84+
   regionalNoise(unit[0]*62+31,unit[1]*62-43,unit[2]*62+13)*.46-.65;
  const reflectance=.94+.19*Math.tanh(elevation*4)+.22*mottling-.27*Math.min(1,slope*8);
  const depth=Math.max(0,Math.min(1,-elevation*13));
  // Ice distribution is a color proxy using the archived bulk ice inventory.
  const frost=Math.max(0,Math.min(.93,ice*(.32+.75*Math.abs(unit[2])**4+.32*Math.max(0,elevation))));
  const land=mineral.map((c,k)=>(.17+.83*c)*reflectance*(1-frost)+[.76,.81,.85][k]!*frost);
  const sea=[.12-.08*depth,.33-.23*depth,.42-.23*depth].map((c,k)=>
   c*(1-frost)+[.75,.84,.90][k]!*frost);
  const blend=hasWater?Math.max(0,Math.min(1,.5-(h-sc.sea_level_m)/Math.max(1,relief*.002))):0;
  for(let k=0;k<3;k++) pixels[i*4+k]=Math.round(255*Math.max(0,Math.min(1,land[k]!*(1-blend)+sea[k]!*blend)));
  pixels[i*4+3]=255;
 }
 const positions=new Float32Array((columns+1)*(rows+1)*3),uv=new Float32Array((columns+1)*(rows+1)*2);
 const indices=new Uint32Array(columns*rows*6);
 let index=0;
 for(let y=0;y<=rows;y++)for(let x=0;x<=columns;x++){
  const id=y*(columns+1)+x;
  const [a,b,c]=geodeticUnit(90-y*180/rows,x*360/columns-180);
  const ground=terrainHeight([a,b,c],sc.terrain_modes,sc.terrain_model,
   relief,sc.parameters.terrain_shape_exponent);
  const radius=160*(1+(hasWater?Math.max(ground,sc.sea_level_m):ground)/sc.radius_m);
  positions.set([radius*a,radius*c,radius*b],id*3);
  uv.set([x/columns,y/rows],id*2);
  if(y<rows&&x<columns){
   const below=id+columns+1;
   indices.set([id,below,id+1,id+1,below,below+1],index);
   index+=6;
  }
 }
 worker.postMessage({width,height,columns,pixels,positions,uv,indices},
  [pixels.buffer,positions.buffer,uv.buffer,indices.buffer]);
};
