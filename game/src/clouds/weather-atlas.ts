export const CLOUD_WEATHER_VERSION='p238-bis-weather-v1';

export interface WeatherAtlasInput {
  grid:[number,number];targetWidth:number;seed:number;active:boolean[];
}

const TAU=2*Math.PI;

export function buildWeatherAtlas({grid,targetWidth,seed,active}:WeatherAtlasInput){
  const [rows,columns]=grid;
  const tileW=Math.max(1,Math.floor(targetWidth/columns));
  const tileH=Math.max(1,Math.floor(targetWidth/(2*rows)));
  const width=tileW*columns,height=tileH*rows;
  const texture=new Uint8Array(width*height);
  const sample=new Float32Array(tileW*tileH);
  const angles=Array.from({length:width},(_,x)=>TAU*(x+.5)/width-Math.PI);
  const cos=angles.map(x=>Math.cos(x)),sin=angles.map(x=>Math.sin(x));
  const phase=(seed>>>0)%8123*.00329;
  for(let cell=0;cell<active.length;cell++){
    if(!active[cell])continue;
    const left=(cell%columns)*tileW, top=Math.floor(cell/columns)*tileH;
    let mean=0,min=Infinity,max=-Infinity;
    for(let y=0;y<tileH;y++){
      const z=2*(top+y+.5)/height-1,r=Math.sqrt(1-z*z);
      for(let x=0;x<tileW;x++){
        const a=r*cos[left+x]!,b=r*sin[left+x]!;
        const warp=Math.sin(17*a-21*b+13*z+phase);
        const ridge=Math.sin(47*a+41*b-23*z+phase+1.18*warp);
        const secondary=Math.sin(153*a-116*b+141*z-phase+.8*ridge);
        const val=.53*ridge+.29*warp+.18*secondary;
        sample[y*tileW+x]=val;mean+=val;
        min=Math.min(min,val);max=Math.max(max,val);
      }
    }
    mean/=sample.length;
    const scale=126/Math.max(.75,max-mean,mean-min);
    // Error feedback keeps the cell sum within one quantization unit. The
    // decoded modulation is divided by 128, so cell-average mass stays fixed.
    let error=0;
    for(let y=0;y<tileH;y++)for(let x=0;x<tileW;x++){
      const value=128+(sample[y*tileW+x]!-mean)*scale+error;
      const rounded=Math.round(value);
      error=value-rounded;
      texture[(top+y)*width+left+x]=rounded;
    }
  }
  return {width,height,texture};
}

export function cloudGrain(seed:number){
  const cells=6,grain=new Float32Array(cells**3*3);
  let state=seed|0;
  for(let i=0;i<grain.length;i++){
    state=(Math.imul(state,1664525)+1013904223)|0;
    grain[i]=(state>>>0)/4294967296;
  }
  return grain;
}

/** Repeatable cellular erosion texture with periodic neighbor search. */
export function buildCloudDetail(size:number,seed:number){
  const cells=6,grain=cloudGrain(seed);
  const result=new Uint8Array(size**3);
  for(let z=0;z<size;z++)for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const u=cells*x/size,v=cells*y/size,w=cells*z/size;
    const i=Math.floor(u),j=Math.floor(v),k=Math.floor(w);
    let nearest=3;
    for(let dz=-1;dz<=1;dz++)for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
      const a=i+dx,b=j+dy,c=k+dz;
      const index=3*(((c+cells)%cells*cells+(b+cells)%cells)*cells+(a+cells)%cells);
      const distance=(a+grain[index]!-u)**2+(b+grain[index+1]!-v)**2+(c+grain[index+2]!-w)**2;
      nearest=Math.min(nearest,distance);
    }
    result[(z*size+y)*size+x]=Math.round(255*Math.max(0,1-Math.sqrt(nearest)));
  }
  return result;
}
