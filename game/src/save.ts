export interface PlayerSave{schema:'p1-player-save-v1';runId:string;sourceHash:string;latitudeDeg:number;longitudeDeg:number;heightM:number;camera:'first'|'third';cameraDistanceM?:number;savedAt:string}
export const saveKey=(id:string)=>'threebody:p1:player:'+id;
export function storePlayer(v:PlayerSave){localStorage.setItem(saveKey(v.runId),JSON.stringify(v))}
export function loadPlayer(id:string,hash:string):PlayerSave|null{
  try{
    const raw=localStorage.getItem(saveKey(id));
    if(!raw)return null;
    const v=JSON.parse(raw) as PlayerSave;
    if(v.schema!=='p1-player-save-v1'||v.runId!==id||v.sourceHash!==hash||
      !Number.isFinite(v.latitudeDeg)||Math.abs(v.latitudeDeg)>89.9||
      !Number.isFinite(v.longitudeDeg)||Math.abs(v.longitudeDeg)>180||
      !Number.isFinite(v.heightM)||v.heightM<0||
      (v.camera!=='first'&&v.camera!=='third'))return null;
    const distance=v.cameraDistanceM;
    if(distance!==undefined&&(!Number.isFinite(distance)||distance<2.2||distance>13)){
      delete v.cameraDistanceM;
    }
    return v;
  }catch{return null}
}
