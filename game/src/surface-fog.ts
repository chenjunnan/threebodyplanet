import type {EnvironmentPoint} from './api.ts';
import {environmentField,weatherState} from './environment.ts';

export interface SurfaceFogState {
  rangeM:number;
  heightM:number;
  opacity:number;
}
export const NO_SURFACE_FOG:SurfaceFogState={rangeM:0,heightM:0,opacity:0};

function ramp(value:number,low:number,high:number){
  const t=Math.max(0,Math.min(1,(value-low)/(high-low)));
  return t*t*(3-2*t);
}

/** Display-only mist for the archived water fog diagnostic. The v1 archive has no
 * surface aerosol or droplet inventory, so it cannot justify an opaque fog bank. */
export function surfaceFog(environment:EnvironmentPoint):SurfaceFogState{
  const weather=weatherState(environment);
  if(!['COMPUTED','PARAMETERIZED'].includes(weather.quality)||!weather.events.includes('FOG'))return NO_SURFACE_FOG;
  const read=(field:string)=>{
    const {quality,value}=environmentField(environment,field);
    return ['COMPUTED','PARAMETERIZED'].includes(quality)?value:null;
  };
  const pressure=read('surface_pressure'),density=read('air_density');
  const humidity=read('relative_humidity'),vapor=read('specific_humidity');
  const dew=read('dew_point'),air=read('air_temperature');
  const east=read('eastward_wind'),north=read('northward_wind');
  if(pressure===null||density===null||humidity===null||vapor===null||
     dew===null||air===null||east===null||north===null||pressure<=0||density<=0||vapor<=0)return NO_SURFACE_FOG;
  const saturation=ramp(humidity,.94,1)*(1-ramp(Math.max(0,air-dew),.18,1.4));
  const condensable=ramp(density*vapor,.00008,.0025)*ramp(density,.03,.55);
  const wind=Math.hypot(east,north),retention=1-ramp(wind,3,9);
  const support=saturation*condensable*retention;
  if(support<.003)return NO_SURFACE_FOG;
  // Broader, more transparent mist with modest mixing, suppression in strong wind.
  return {rangeM:(65+285*support)*(1+.24*ramp(wind,0,4)),
    heightM:8+27*support+10*ramp(wind,0,4),
    opacity:.22*support};
}
