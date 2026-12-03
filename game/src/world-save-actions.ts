export interface WorldSaveIdentity {
  run_id:string;
  initial_state_sha256:string|null;
  environment_result_sha256:string|null;
}

/** A legacy pose key can be reused by another run with the same name, so verify its value. */
export function deleteWorldSaves(storage:Pick<Storage,'getItem'|'removeItem'>,identity:WorldSaveIdentity){
  const hex=/^[a-f0-9]{64}$/;
  const {run_id:run,initial_state_sha256:source,environment_result_sha256:environment}=identity;
  if(!/^[A-Za-z0-9._-]{1,128}$/.test(run)||!source||!hex.test(source))return 0;
  const legacy='threebody:p1:player:'+run;
  const campaign=environment&&hex.test(environment)?
    'threebody:p23:'+run+':'+source+':'+environment:null;
  let removed=0;
  if(campaign&&storage.getItem(campaign)!==null){storage.removeItem(campaign);removed++}
  const old=storage.getItem(legacy);
  if(old){
    let pose:null|{runId?:string;sourceHash?:string}=null;
    try{pose=JSON.parse(old)}catch{/* Preserve unreadable or unrelated saves. */}
    if(pose?.runId===run&&pose.sourceHash===source){storage.removeItem(legacy);removed++}
  }
  return removed;
}
