/** Height of the visible rock triangles beneath a point or a horizontal capsule footprint. */
export function rockSurfaceHeight(triangles:Float32Array,x:number,z:number,radius=0):number{
  let highest=-Infinity;
  const radius2=radius*radius;
  for(let i=0;i<triangles.length;i+=9){
    const ax=triangles[i]!,ay=triangles[i+1]!,az=triangles[i+2]!;
    const bx=triangles[i+3]!,by=triangles[i+4]!,bz=triangles[i+5]!;
    const cx=triangles[i+6]!,cy=triangles[i+7]!,cz=triangles[i+8]!;
    if(x+radius<Math.min(ax,bx,cx)||x-radius>Math.max(ax,bx,cx)||
      z+radius<Math.min(az,bz,cz)||z-radius>Math.max(az,bz,cz))continue;
    const ux=bx-ax,uz=bz-az,vx=cx-ax,vz=cz-az;
    const det=ux*vz-uz*vx;
    if(Math.abs(det)<1e-8)continue;
    const sample=(px:number,pz:number)=>{
      const u=((px-ax)*vz-(pz-az)*vx)/det,v=(ux*(pz-az)-uz*(px-ax))/det;
      if(u>=-1e-6&&v>=-1e-6&&u+v<=1+1e-6)highest=Math.max(highest,ay+(by-ay)*u+(cy-ay)*v);
    };
    sample(x,z);
    if(!radius)continue;
    const gx=((by-ay)*vz-(cy-ay)*uz)/det,gz=(ux*(cy-ay)-vx*(by-ay))/det;
    const slope=Math.hypot(gx,gz);
    if(slope)sample(x+radius*gx/slope,z+radius*gz/slope);
    // The maximum on a clipped triangle edge is at one of its two clipped endpoints.
    for(let vertex=0;vertex<3;vertex++){
      const a=i+vertex*3,b=i+((vertex+1)%3)*3;
      const dx=triangles[b]!-triangles[a]!,dz=triangles[b+2]!-triangles[a+2]!;
      const squared=dx*dx+dz*dz;
      if(squared<1e-12)continue;
      const ox=triangles[a]!-x,oz=triangles[a+2]!-z;
      const center=-(ox*dx+oz*dz)/squared;
      const gap=radius2-(ox+dx*center)**2-(oz+dz*center)**2;
      if(gap<0)continue;
      const span=Math.sqrt(gap/squared),start=Math.max(0,center-span),end=Math.min(1,center+span);
      if(start>end)continue;
      const y=triangles[a+1]!,dy=triangles[b+1]!-y;
      highest=Math.max(highest,y+dy*start,y+dy*end);
    }
  }
  return highest;
}
