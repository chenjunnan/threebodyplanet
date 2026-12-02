export const QUEST_VERSION = 'p23-quests-v1';
export type ObjectiveKind = 'REACH_LOCATION' | 'DISCOVER_POI' | 'SCAN_TARGET' |
  'VISIT_REGION' | 'RETURN_TO_BEACON' | 'USE_TOOL' | 'SUBMIT_REPORT';
export type QuestStatus = 'LOCKED' | 'AVAILABLE' | 'ACTIVE' | 'COMPLETED' | 'REWARDED';
export interface Objective { kind:ObjectiveKind; target:string; label:string }
export interface Reward { exp:number; data:number; unlock?:string }
export interface Quest {
  id:string; name:string; description:string; category:'MAIN'|'SIDE'|'EXPLORATION';
  requires?:string; objectives:readonly Objective[]; reward:Reward;
}
export type QuestEvent = {kind:ObjectiveKind|'ACCEPT'|'CLAIM'|'TRACK'; target:string};
export interface QuestProgress {id:string; status:QuestStatus; done:string[]}
export interface QuestState {version:typeof QUEST_VERSION; tracked:string|null; quests:QuestProgress[]}
export const objectiveKey = (item:Pick<Objective,'kind'|'target'>) => `${item.kind}:${item.target}`;

export class QuestManager {
  readonly definitions:readonly Quest[];
  private progress:QuestProgress[];
  tracked:string|null=null;
  constructor(definitions:readonly Quest[], saved?:QuestState){
    this.definitions=definitions;
    this.progress=definitions.map(q=>({id:q.id,status:q.requires?'LOCKED':'AVAILABLE',done:[]}));
    if(saved){
      this.progress=saved.quests.map(q=>({...q,done:[...q.done]}));
      this.tracked=saved.tracked;
    }
  }
  get states():readonly QuestProgress[]{return this.progress}
  get target(){
    const index=this.progress.findIndex(q=>q.id===this.tracked&&q.status==='ACTIVE');
    return this.definitions[index]?.objectives.find(o=>!this.progress[index]!.done.includes(objectiveKey(o)));
  }
  get completed(){return this.progress.filter(q=>q.status==='COMPLETED'||q.status==='REWARDED')}
  snapshot():QuestState{return {version:QUEST_VERSION,tracked:this.tracked,
    quests:this.progress.map(q=>({...q,done:[...q.done]}))}}
  dispatch(event:QuestEvent):boolean{
    if(event.kind==='ACCEPT'||event.kind==='CLAIM'||event.kind==='TRACK'){
      const quest=this.progress.find(q=>q.id===event.target);
      if(!quest)return false;
      if(event.kind==='TRACK'){
        if(quest.status!=='ACTIVE'||this.tracked===quest.id)return false;
        this.tracked=quest.id;return true;
      }
      if(event.kind==='ACCEPT'&&quest.status==='AVAILABLE'){
        quest.status='ACTIVE';this.tracked=quest.id;return true;
      }
      if(event.kind==='CLAIM'&&quest.status==='COMPLETED'){
        quest.status='REWARDED';
        if(this.tracked===quest.id)this.tracked=this.progress.find(q=>q.status==='ACTIVE')?.id??null;
        for(const [i,item] of this.progress.entries()){
          if(item.status==='LOCKED'&&this.definitions[i]?.requires===quest.id)item.status='AVAILABLE';
        }
        return true;
      }
      return false;
    }
    const key=objectiveKey({kind:event.kind,target:event.target});
    let changed=false;
    for(const [i,quest] of this.progress.entries()){
      if(quest.status!=='ACTIVE'||quest.done.includes(key))continue;
      const goals=this.definitions[i]!.objectives;
      if(!goals.some(goal=>objectiveKey(goal)===key))continue;
      quest.done.push(key);changed=true;
      if(quest.done.length===goals.length)quest.status='COMPLETED';
    }
    return changed;
  }
  get reward():Reward{
    let exp=0,data=0;
    for(const [i,progress] of this.progress.entries())if(progress.status==='REWARDED'){
      const reward=this.definitions[i]!.reward;exp+=reward.exp;data+=reward.data;
    }
    return {exp,data};
  }
  get unlocks(){return this.definitions.flatMap((q,i)=>q.reward.unlock&&this.progress[i]?.status==='REWARDED'?[q.reward.unlock]:[])}
}

export function validQuestState(value:unknown,definitions:readonly Quest[]):value is QuestState{
  if(!value||typeof value!=='object')return false;
  const state=value as QuestState;
  if(state.version!==QUEST_VERSION||!Array.isArray(state.quests)||state.quests.length!==definitions.length)return false;
  const allowed:QuestStatus[]=['LOCKED','AVAILABLE','ACTIVE','COMPLETED','REWARDED'];
  for(const [i,q] of definitions.entries()){
    const progress=state.quests[i];
    if(!progress||progress.id!==q.id||!allowed.includes(progress.status)||!Array.isArray(progress.done))return false;
    const keys=q.objectives.map(objectiveKey);
    if(new Set(progress.done).size!==progress.done.length||progress.done.some(key=>!keys.includes(key)))return false;
    const unlocked=!q.requires||state.quests.some(other=>other?.id===q.requires&&other.status==='REWARDED');
    if(unlocked===(progress.status==='LOCKED'))return false;
    if(['LOCKED','AVAILABLE'].includes(progress.status)&&progress.done.length)return false;
    if(['COMPLETED','REWARDED'].includes(progress.status)!==(progress.done.length===keys.length))return false;
  }
  return state.tracked===null||state.quests.some(q=>q.id===state.tracked&&['ACTIVE','COMPLETED'].includes(q.status));
}
