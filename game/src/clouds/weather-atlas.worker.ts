import {buildWeatherAtlas,buildCloudDetail,type WeatherAtlasInput} from './weather-atlas';

const worker=self as unknown as {
  onmessage:((event:MessageEvent<WeatherAtlasInput&{id:number;edge:number}>)=>void)|null;
  postMessage(value:unknown,transfer:Transferable[]):void;
};

worker.onmessage=event=>{
  const {id,edge,seed}=event.data;
  const atlas=buildWeatherAtlas(event.data);
  worker.postMessage({id,atlas},[atlas.texture.buffer]);
  if(edge>0){
    const detail=buildCloudDetail(edge,seed);
    worker.postMessage({id,edge,detail},[detail.buffer]);
  }
};
