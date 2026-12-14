import type {Vec3} from '../physics';

/** Least-squares plane through ground samples beneath the authored, yawed footprint. */
export function footprintSlope(points:readonly Vec3[]):[number,number]{
  const mean=[0,0,0];
  for(const point of points)for(let i=0;i<3;i++)mean[i]!+=point[i]!/points.length;
  let xx=0,xz=0,zz=0,xy=0,zy=0;
  for(const p of points){
    const x=p[0]-mean[0]!,y=p[1]-mean[1]!,z=p[2]-mean[2]!;
    xx+=x*x;xz+=x*z;zz+=z*z;xy+=x*y;zy+=z*y;
  }
  const determinant=xx*zz-xz*xz;
  return determinant>1e-10?[(zz*xy-xz*zy)/determinant,(xx*zy-xz*xy)/determinant]:[0,0];
}

export function rockTilt(dx:number,dz:number,alignment:number,maxRadians:number){
  return Math.min(maxRadians,alignment*Math.atan(Math.hypot(dx,dz)));
}

/** Signed ground-up translation and residual gaps for this fixed rotation. */
export function contactTranslation(offsets:readonly number[],scale:number){
  const high=Math.max(...offsets),low=Math.min(...offsets);
  const embed=Math.min(.24*scale,.035*scale+.45*(high-low));
  const translation=high-embed,largestGap=translation-low;
  return {translation,largestGap,accepted:Number.isFinite(translation)&&largestGap<=.42*scale};
}
