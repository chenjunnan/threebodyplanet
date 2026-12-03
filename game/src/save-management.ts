import { deleteWorldSaves, type WorldSaveIdentity } from './world-save-actions';

export async function manageSaves(root:HTMLElement,run:string){
  const panel=document.createElement('section');
  panel.id='chooser';
  const heading=document.createElement('h1');heading.textContent='管理本浏览器的存档';
  const status=document.createElement('p');status.setAttribute('role','status');
  const back=document.createElement('a');
  back.href='/?'+new URLSearchParams({run})+'#/game-worlds';back.textContent='返回游戏世界';
  panel.append(heading,status,back);
  root.append(panel);
  try{
    if(!/^[A-Za-z0-9._-]{1,128}$/.test(run))throw Error('缺少有效的 Run ID');
    const response=await fetch('/api/v1/worlds/'+encodeURIComponent(run)+'/deletion-preview');
    if(!response.ok)throw Error('无法验证该世界的存档身份');
    const info=await response.json() as {save_identity?:WorldSaveIdentity};
    const identity=info.save_identity;
    if(!identity?.initial_state_sha256||identity.run_id!==run)throw Error('没有可验证的初态来源');
    status.textContent=run+' · 操作只影响此浏览器中来源匹配的存档。';
    const form=document.createElement('form'), label=document.createElement('label');
    label.textContent='输入 Run ID 确认删除 ';
    const input=document.createElement('input');input.autocomplete='off';input.required=true;
    label.append(input);form.append(label);
    const submit=document.createElement('button');submit.textContent='删除此世界的本地存档';
    form.append(submit);panel.append(form);
    form.onsubmit=event=>{
      event.preventDefault();
      if(input.value!==run){status.textContent='Run ID 不匹配，存档已保留';return;}
      try{status.textContent='已删除 '+deleteWorldSaves(localStorage,identity)+' 项本地存档'}
      catch{status.textContent='浏览器拒绝访问存档。'}
    };
  }catch(error){status.textContent=error instanceof Error?error.message:String(error);}
}
