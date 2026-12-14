/** A frozen server-side reservoir footprint. Spans have exclusive column ends. */
export interface ClosedWaterBasin {
  model:'p2310_closed_water_basin_v1'|'p2310_paired_water_basin_v2';
  receiver?:{level_m:number;spans:number[][]}|null;
  latitude_deg:number;
  longitude_deg:number;
  spacing_deg:number;
  half_cells:number;
  spans:number[][];
  level_m:number;
  source_sha256:string;
}

export function basinLevelAt(basin:ClosedWaterBasin|null|undefined,latitude:number,longitude:number){
  if(!basin)return null;
  const {half_cells:half,spacing_deg:step}=basin;
  const row=Math.floor((latitude-basin.latitude_deg)/step+half+.5);
  const longitudeOffset=((longitude-basin.longitude_deg+540)%360)-180;
  const column=Math.floor(longitudeOffset/step+half+.5);
  if(row<0||row>2*half||column<0||column>2*half)return null;
  const lookup=(pool:{level_m:number;spans:number[][]})=>{
    const spans=pool.spans.find(item=>item[0]===row);
    if(!spans)return null;
    for(let i=1;i<spans.length;i+=2){
      if(column>=spans[i]!&&column<spans[i+1]!)return pool.level_m;
    }
    return null;
  };
  return lookup(basin)??(basin.model==='p2310_paired_water_basin_v2'&&basin.receiver
    ?lookup(basin.receiver):null);
}
