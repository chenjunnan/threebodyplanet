import {add, cross, dot, length, normalize, scale, sub, type Vec3} from './physics.ts';

export const STAR_IDS=['star-1','star-2','star-3'] as const;
export const STAR_LABELS=['恒星 A','恒星 B','恒星 C'] as const;
export type ObservationTarget='planet-1'|typeof STAR_IDS[number];
export const GLOBE_RADIUS=160;

export function inertialToFixedBasis(axis0:Vec3,angle:number):[Vec3,Vec3,Vec3]{
 const axis=normalize(axis0);
 const reference:Vec3=Math.abs(axis[0])<.9?[1,0,0]:[0,1,0];
 const first=normalize(sub(reference,scale(axis,dot(reference,axis))));
 const second=cross(axis,first);
 const x=add(scale(first,Math.cos(angle)),scale(second,Math.sin(angle)));
 return [x,cross(axis,x),axis];
}

export function basisProject(basis:readonly Vec3[],direction:Vec3):Vec3 {
 return [dot(direction,basis[0]!),dot(direction,basis[1]!),dot(direction,basis[2]!)];
}

export function angularDiameter(radius:number,distance:number){
 return 2*Math.asin(Math.min(1,radius/Math.max(radius,distance)));
}

/** Conservative reference-sphere blockage of the stellar centre ray. */
export function planetOccludes(observer:Vec3,direction:Vec3, radius:number, distance:number){
 const closest=-dot(observer,direction);
 return closest>0&&closest<distance&&length(add(observer,scale(direction,closest)))<radius;
}

export function wholePlanetAltitude(radius:number,bound:number,fov:number,aspect:number){
 const shortFov=2*Math.atan(Math.min(1,aspect)*Math.tan(fov/2));
 return (radius+bound)/Math.sin(shortFov*.43)-radius;
}
