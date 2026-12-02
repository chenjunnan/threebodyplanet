import type { Poi } from './poi';

export type ScanTarget=Pick<Poi,'id'|'rangeM'|'durationS'>;
export type ScanTick={kind:'COMPLETE'|'INTERRUPTED'; id:string};
export class Scanner {
  private run:{target:ScanTarget;startedMs:number}|null=null;
  progress=0;
  get activeId(){return this.run?.target.id??null}
  start(target:ScanTarget,distanceM:number,nowMs:number){
    if(this.run||!Number.isFinite(distanceM)||distanceM>target.rangeM||distanceM<0)return false;
    this.progress=0;this.run={target,startedMs:nowMs};return true;
  }
  cancel(){this.run=null;this.progress=0}
  tick(distanceM:number,nowMs:number):ScanTick|null{
    const run=this.run;if(!run)return null;
    if(!Number.isFinite(distanceM)||distanceM>run.target.rangeM){
      this.cancel();return {kind:'INTERRUPTED',id:run.target.id};
    }
    this.progress=Math.min(1,Math.max(0,(nowMs-run.startedMs)/1000/run.target.durationS));
    if(this.progress<1)return null;
    this.cancel();return {kind:'COMPLETE',id:run.target.id};
  }
}
