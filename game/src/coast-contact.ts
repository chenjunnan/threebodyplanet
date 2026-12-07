import {cross,dot,sub,type Vec3} from './physics.ts';

export const SHORE_DEPTH_M=2.8;
export const OFFSHORE_WAVE_DEPTH_M=7;
export type CoastPoint={xyz:Vec3;depth:number;shore:number};

/** Use tangent grade (rise / horizontal run), independent of the camera or LOD. */
export function shoreSlopeWeight(grade:number){
  if(!Number.isFinite(grade))return 0;
  const t=Math.max(0,Math.min(1,(grade-.18)/(.36-.18)));
  return 1-t*t*(3-2*t);
}

/** The rendered face also has to be gentle where it meets water. */
export function shoreFaceWeight(a:Vec3,b:Vec3,c:Vec3,up:Vec3){
  const normal=cross(sub(b,a),sub(c,a));
  const size=Math.hypot(...normal),vertical=Math.abs(dot(normal,up));
  const grade=vertical>0?Math.sqrt(Math.max(0,size*size-vertical*vertical))/vertical:Infinity;
  return shoreSlopeWeight(grade);
}

/** Clip the displayed water geometry against a bathymetry contour. */
export function coastPolygon(points:readonly CoastPoint[],level=0,deep=true):CoastPoint[]{
  const polygon:CoastPoint[]=[];
  if(!points.length)return polygon;
  const inside=(depth:number)=>deep?depth>=level:depth<=level;
  let a=points.at(-1)!;
  for(const b of points){
    if(inside(a.depth)!==inside(b.depth)){
      const fraction=(a.depth-level)/(a.depth-b.depth);
      if(fraction>0&&fraction<1)polygon.push({
        xyz:a.xyz.map((value,i)=>value+fraction*(b.xyz[i]!-value)) as Vec3,
        depth:level,shore:a.shore+(b.shore-a.shore)*fraction,
      });
    }
    if(inside(b.depth))polygon.push(b);
    a=b;
  }
  return polygon;
}
