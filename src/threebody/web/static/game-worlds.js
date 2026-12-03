(function(){
  'use strict';
  const web=window.ThreeBodyWeb,page=document.querySelector('#page-game-worlds');
  page.classList.add('game-world-center');
  const area=document.createElement('div');
  area.innerHTML=`
    <div id="gw-stats" class="gw-stats" aria-label="世界概览"></div>
    <div class="gw-layout">
      <section class="panel gw-sidebar" aria-label="世界列表">
        <label>搜索世界<input id="gw-search" type="search" placeholder="世界名称或 Run ID"></label>
        <label>筛选<select id="gw-filter">
          <option value="all">全部世界</option><option value="playable">可进入游戏</option>
          <option value="running">科学计算中</option><option value="missing">缺少科学数据</option>
          <option value="failed">计算失败</option><option value="incompatible">数据不兼容</option>
          <option value="legacy">历史归档</option><option value="trash">回收站</option>
        </select></label>
        <button id="gw-refresh" type="button">刷新目录</button>
        <div id="gw-list" class="gw-list"></div>
      </section>
      <section id="gw-detail" class="panel gw-detail" aria-label="当前世界详情"></section>
    </div>
    <p id="gw-status" role="status"></p>
    <dialog id="gw-dialog" class="gw-dialog"></dialog>`;
  page.append(area);
  const by=id=>document.getElementById(id);
  const text=(tag,value,cls)=>{const n=document.createElement(tag);n.textContent=value;if(cls)n.className=cls;return n;};
  const link=(label,href,id)=>{const a=text('a',label);a.href=href;if(id)a.id=id;return a;};
  const button=(label,click,id)=>{const b=text('button',label);b.type='button';b.onclick=click;if(id)b.id=id;return b;};
  const status=message=>{by('gw-status').textContent=message;};
  const pending=r=>r.state.endsWith('_RUNNING')||r.state.endsWith('_QUEUED')||r.state==='VALIDATING';
  const missing=r=>['ORBIT_READY','CREATED','PAUSED'].includes(r.state);
  const title={CREATED:'待计算',ORBIT_QUEUED:'轨道排队',ORBIT_RUNNING:'轨道计算中',
    ORBIT_READY:'轨道已就绪，需集成环境',ENVIRONMENT_QUEUED:'环境排队',
    ENVIRONMENT_RUNNING:'环境计算中',VALIDATING:'验证中',GAME_READY:'可进入游戏',
    PAUSED:'已暂停',FAILED:'计算失败',INCOMPATIBLE:'数据不兼容',TRASHED:'已移入回收站',
    MOVING:'归档移入中',RESTORING:'恢复中',PURGING:'永久删除中'};
  const checks={READY:'通过',MISSING:'缺少',RUNNING:'计算中',FAILED:'失败',
    INCOMPATIBLE:'不兼容',NOT_APPLICABLE:'不适用',PENDING_VALIDATION:'待验证'};
  const operations={start:'开始轨道计算',resume:'恢复科学计算',analyze:'补算或恢复集成环境',
    import_initial:'需要可验证的四体初态',import_environment_config:'需要显式大气配置',
    inspect:'检查或创建兼容版本'};
  const operatorRoute=run=>'/api/v1/worlds/'+encodeURIComponent(run);
  let worlds=[],trash=[],selected=null,serial=0,refreshing=null,timer=null;
  const query=()=>new URLSearchParams({...Object.fromEntries(new URLSearchParams(location.search)),
    ...Object.fromEntries(new URLSearchParams(location.hash.split('?')[1]??''))});
  const fmt=v=>v==null?'未记录':Number(v).toLocaleString('zh-CN',{maximumSignificantDigits:6});
  const span=v=>v?fmt(v[0])+' – '+fmt(v[1])+' s':'尚无已验证范围';
  const bytes=n=>n==null?'未记录':(n/1048576).toFixed(2)+' MiB';
  const scope=()=>by('gw-filter').value;
  function listRows(){
    const kind=scope(),keyword=by('gw-search').value.trim().toLowerCase();
    const filters={playable:w=>w.can_enter_game,running:pending,missing,failed:w=>w.state==='FAILED',
      incompatible:w=>w.state==='INCOMPATIBLE',legacy:w=>w.legacy};
    return (kind==='trash'?trash:worlds).filter(w=>(!filters[kind]||filters[kind](w))&&
      [w.name,w.run_id].join(' ').toLowerCase().includes(keyword));
  }
  function choose(run){
    selected=run;
    const q=query();
    if(q.get('run')&&q.get('run')!==run)for(const key of [...q.keys()])q.delete(key);
    q.set('run',run);
    if(scope()==='trash')q.set('list','trash');else q.delete('list');
    history.replaceState(null,'','/?'+q+'#/game-worlds');
    drawList();void showDetail();
  }
  function drawList(){
    const list=by('gw-list');
    list.replaceChildren(...listRows().map(w=>{
      const b=button(w.name,()=>choose(w.run_id));
      b.setAttribute('aria-pressed',String(w.run_id===selected));
      b.append(text('small',w.run_id+' · '+(title[w.state]??w.state)));
      if(w.revision_id)b.append(text('small','版本 '+w.revision_id));
      if(w.created_at)b.append(text('small',new Date(w.created_at).toLocaleString('zh-CN')));
      return b;
    }));
    if(!list.children.length)list.append(text('p','没有符合筛选的世界。','muted'));
    const stats=[['全部世界',worlds.length],['可玩',worlds.filter(w=>w.can_enter_game).length],
      ['计算中',worlds.filter(pending).length],['缺少数据',worlds.filter(missing).length],
      ['失败或不兼容',worlds.filter(w=>['FAILED','INCOMPATIBLE'].includes(w.state)).length]];
    by('gw-stats').replaceChildren(...stats.map(([label,count])=>{
      const n=text('span',label);n.prepend(text('strong',String(count)));return n;
    }));
  }
  async function refresh(){
    if(refreshing)return refreshing;
    refreshing=(async()=>{
      try{
        const [active,removed]=await Promise.all([web.get('/api/v1/worlds/catalog'),
          web.get('/api/v1/worlds/trash')]);
        if(web.getState('route')!=='game-worlds')return;
        worlds=active.worlds;trash=removed.worlds;
        const values=listRows();
        if(!values.some(w=>w.run_id===selected))selected=values[0]?.run_id??null;
        drawList();await showDetail();
      }catch(e){status(e.message);}
    })();
    try{await refreshing;}finally{refreshing=null;}
  }
  function add(dl,label,value){dl.append(text('dt',label),text('dd',value));}
  function beginDialog(titleText,description){
    const d=by('gw-dialog');
    if(d.open)d.close();
    d.replaceChildren(text('h3',titleText),text('p',description));
    d.showModal();
    return d;
  }
  function confirmation(d,message,execute){
    const label=text('label',message);
    const input=document.createElement('input');input.type='text';input.autocomplete='off';
    const feedback=text('p','');feedback.setAttribute('role','status');
    const submit=button('确认操作',async()=>{
      submit.disabled=true;
      try{await execute(input.value);d.close();await refresh();}
      catch(e){feedback.textContent=e.message;}
      finally{submit.disabled=false;}
    },'gw-confirm');
    input.id='gw-confirmation';
    label.append(input);
    d.append(label,button('取消',()=>d.close(),'gw-cancel'),submit,feedback);
  }
  async function deletion(row){
    try{
      const info=await web.get(operatorRoute(row.run_id)+'/deletion-preview');
      const d=beginDialog('删除预检',row.name+' · '+bytes(info.size_bytes));
      const ul=document.createElement('ul');
      for(const item of info.components)ul.append(text('li',item.path+' · '+bytes(item.size_bytes)));
      for(const blocker of info.blockers)ul.append(text('li',blocker,'gw-warn'));
      if(info.dependents.length)ul.append(text('li','依赖世界 '+info.dependents.join('、')));
      d.append(ul,text('p','浏览器游戏存档将独立处理。'));
      const selection=document.createElement('select');selection.id='gw-delete-scope';
      selection.append(new Option('仅移出游戏目录，保留科学归档','hide'),
        new Option('将世界和列出的科学归档移入回收站','archives'));
      selection.options[0].disabled=!info.allow_hide;
      selection.options[1].disabled=!info.allow_archive_delete;
      d.append(selection);
      if(info.allow_hide||info.allow_archive_delete){
        confirmation(d,'输入完整 Run ID '+row.run_id,async confirmation=>{
          await web.post(operatorRoute(row.run_id)+'/delete',{
            scope:selection.value,preview_token:info.preview_token,confirmation});
          by('gw-filter').value='trash';
          status('已移入回收站 · '+row.run_id);
        });
      }else d.append(button('关闭',()=>d.close()));
    }catch(e){status(e.message);}
  }
  function trashDetail(d,row){
    d.append(text('h3',row.name),text('p',(title[row.state]??row.state)+' · '+row.run_id),
      text('p',(row.scope==='hide'?'科学归档原地保留':'科学归档位于回收站')+' · '+bytes(row.size_bytes)),
      text('p','操作时间 '+new Date(row.deleted_at).toLocaleString('zh-CN')));
    if(row.state!=='TRASHED')return;
    d.append(button('恢复世界',async()=>{
      try{
        await web.post(operatorRoute(row.run_id)+'/restore',{});
        by('gw-filter').value='all';status('已恢复 '+row.run_id);await refresh();
      }catch(e){status(e.message);}
    },'gw-restore'));
    if(row.scope==='archives')d.append(button('永久删除',()=>{
      const dialog=beginDialog('永久删除',row.run_id+' · '+bytes(row.size_bytes));
      confirmation(dialog,'输入「永久删除 '+row.run_id+'」',async confirmation=>{
        await web.post(operatorRoute(row.run_id)+'/purge',{confirmation});
        status('已永久删除 '+row.run_id);
      });
    },'gw-purge'));
    d.append(link('管理此浏览器的游戏存档','/game/?'+new URLSearchParams({
      mode:'save-management',run:row.run_id,
    })));
  }
  function gameContext(d,row){
    const incoming=query(),form=document.createElement('form');
    form.className='gw-section';
    form.innerHTML=`<h4>联动观察位置</h4><div class="world-controls">
      <label>归档时间（s）<input id="gw-time" name="t_s" type="number" step="any" required></label>
      <label>纬度（°）<input name="latitude_deg" type="number" min="-89.9" max="89.9" step="any"></label>
      <label>经度（°）<input name="longitude_deg" type="number" min="-180" max="180" step="any"></label>
      <label>观测海拔（m）<input name="observer_height_m" type="number" min="-100000" max="100000" step="any"></label>
      <label>视线仰角（°）<input name="view_elevation_deg" type="number" min="-77.35" max="77.35" step="any"></label>
      <label>视线方位（°）<input name="view_azimuth_deg" type="number" min="-180" max="180" step="any"></label>
      </div>`;
    const [min,max]=row.coverage_s;
    const values={t_s:min,latitude_deg:0,longitude_deg:0,observer_height_m:2,
      view_elevation_deg:0,view_azimuth_deg:0};
    for(const [key,value] of Object.entries(values))
      form.elements[key].value=incoming.get('run')===row.run_id?incoming.get(key)??value:value;
    const time=form.elements.t_s;time.min=min;time.max=max;
    const actions=text('div','','gw-actions');
    const observe=text('button','在 Game 中科学观察');
    observe.id='observe-in-game';
    const ctx=()=>new URLSearchParams({run:row.run_id,world:row.world_id,
      revision:row.revision_id??'',terrain:row.terrain_contract_sha256,
      result:row.environment_result_sha256,...Object.fromEntries(new FormData(form))});
    form.onsubmit=e=>{
      e.preventDefault();
      if(form.reportValidity())location.href='/game/?'+ctx()+'&mode=observation';
    };
    actions.append(observe);
    for(const [route,label] of [['orbit','轨道观测'],['environment','科学环境'],['surface','行星地表']]){
      const a=link(label,'/#/'+route,route==='surface'?'catalog-surface':null);
      a.onclick=e=>{if(form.reportValidity())a.href='/?'+ctx()+'#/'+route;else e.preventDefault();};
      actions.append(a);
    }
    form.append(actions);d.append(form);
  }
  function showManagement(d,row){
    d.append(text('h3',row.name),text('p',title[row.state]??row.state,'gw-state'));
    const basic=document.createElement('dl'),config=row.environment_config;
    for(const [label,value] of [
      ['World ID',row.world_id],['Revision ID',row.revision_id],['Run ID',row.run_id],
      ['正式版本创建',row.created_at?new Date(row.created_at).toLocaleString('zh-CN'):null],
      ['归档记录时间',row.archive_modified_at?new Date(row.archive_modified_at).toLocaleString('zh-CN'):null],
      ['世界种子',row.seed],['行星质量',row.planet?fmt(row.planet.mass_kg)+' kg':null],
      ['半径及重力',row.planet?fmt(row.planet.radius_m)+' m · '+fmt(row.planet.gravity_m_s2)+' m/s²':null],
      ['轨道范围',span(row.orbit_coverage_s)],['环境范围',span(row.environment_coverage_s)],
      ['共同可玩时间',span(row.coverage_s)],['历史 C0/C1',row.has_legacy_thermal?'本地有归档':'未见归档'],
      ['地形起伏',row.terrain?fmt(row.terrain.relief_m)+' m':row.can_enter_game?'18,000 m（历史地形规则）':null],
    ])add(basic,label,value??'未记录');
    if(config){
      add(basic,'地表物质先验',config.material_profile.components.map(x=>
        x.material_id+' '+fmt(x.mass_fraction*100)+'%').join(' · '));
      const inventory=config.atmosphere;
      add(basic,'初始大气',Object.entries(inventory.mole_fractions).filter(([,v])=>v>0)
        .sort((a,b)=>b[1]-a[1]).map(([gas,v])=>gas+' '+fmt(v*100)+'%').join(' · '));
      add(basic,'大气质量与参考压力',fmt(inventory.column_mass_kg_m2*4*Math.PI*
        config.planet_radius_m**2)+' kg · '+fmt(inventory.column_mass_kg_m2*config.surface_gravity_m_s2)+' Pa');
      add(basic,'初始液水和冰',fmt(config.initial_surface_liquid_water_kg_m2)+' / '+
        fmt(config.initial_surface_ice_kg_m2)+' kg/m²');
    }else if(row.environment_prior)add(basic,'初始大气',row.environment_prior.status+' · 生成器先验');
    d.append(basic);
    const actions=text('div','','gw-actions'),q=new URLSearchParams({run:row.run_id});
    if(row.can_enter_game){
      actions.append(link('开始游戏','/game/?'+q,'catalog-game'),
        link('继续游戏','/game/?'+q+'&enter=1','gw-continue'));
    }
    if(['start','resume','analyze'].includes(row.next_action)){
      actions.append(button(operations[row.next_action],async()=>{
        const dialog=beginDialog('确认科学任务',row.next_action==='analyze'?
          '复用 '+(row.orbit_run_id??row.run_id)+' 的轨道，补算或恢复 M7.2/M7.3 环境归档。':
          '运行 '+row.run_id+' 的既有科学计划。');
        dialog.append(button('取消',()=>dialog.close()),button('启动任务',async()=>{
          try{await web.post(operatorRoute(row.run_id)+'/recover',{});dialog.close();
            status('已提交科学任务');await refresh();}
          catch(e){status(e.message);dialog.close();}
        },'gw-confirm-task'));
      },'world-recover'));
    }
    if(['import_initial','import_environment_config','inspect'].includes(row.next_action))
      actions.append(link('创建兼容世界版本','/?'+new URLSearchParams({import:row.run_id})+'#/worlds'));
    if(!row.can_enter_game&&row.orbit_coverage_s)
      actions.append(link('查看已有轨道','/?'+q+'#/orbit'));
    actions.append(link('科学任务详情','/?'+q+'#/tasks'),
      button('删除或移出目录',()=>void deletion(row),'gw-delete'));
    d.append(actions);
    if(row.can_enter_game)gameContext(d,row);
    d.append(text('h4','游戏准入检查'));
    const checklist=text('ul','','gw-checks');
    for(const item of row.checks){
      const li=text('li',item.label+' · '+(checks[item.status]??item.status));
      li.dataset.check=item.code;
      li.append(text('small',item.message+(item.suggestedAction?' · '+
        (operations[item.suggestedAction]??item.suggestedAction):'')));
      checklist.append(li);
    }
    d.append(checklist);
    if(row.issues.length)d.append(text('p',row.issues.join(' · '),'gw-warn'));
    const hashes=document.createElement('details');
    const source=document.createElement('dl');
    for(const [label,value] of [['初态',row.initial_state_sha256],['世界配置',row.world_config_sha256],
      ['环境来源',row.environment_result_sha256],['地形契约',row.terrain_contract_sha256]])
      add(source,label,value??'未验证');
    hashes.append(text('summary','来源哈希'),source);d.append(hashes);
  }
  async function showDetail(){
    const number=++serial,d=by('gw-detail'),row=listRows().find(w=>w.run_id===selected);
    if(!row){d.replaceChildren(text('p','选择一个世界查看归档与准入详情。'));return;}
    if(scope()==='trash'){d.replaceChildren();trashDetail(d,row);return;}
    try{
      const info=await web.get(operatorRoute(row.run_id)+'/management');
      if(number!==serial||web.getState('route')!=='game-worlds')return;
      d.replaceChildren();showManagement(d,info);
    }catch(e){if(number===serial)d.replaceChildren(text('p',e.message,'gw-warn'));}
  }
  by('gw-filter').onchange=()=>{const next=listRows()[0];selected=next?.run_id??null;
    if(next)choose(next.run_id);else {drawList();void showDetail();}};
  by('gw-search').oninput=()=>{if(!listRows().some(w=>w.run_id===selected))
    selected=listRows()[0]?.run_id??null;drawList();void showDetail();};
  by('gw-refresh').onclick=()=>void refresh();
  window.addEventListener('focus',()=>{if(web.getState('route')==='game-worlds')void refresh();});
  function enter(){
    const q=query();selected=q.get('run');
    by('gw-filter').value=q.get('list')==='trash'?'trash':'all';
    void refresh();
  }
  window.addEventListener('threebody-route',e=>{if(e.detail==='game-worlds')enter();});
  web.onRoute('game-worlds',{
    enter:()=>{enter();timer=window.setInterval(()=>{if(!document.hidden&&worlds.some(pending))
      void refresh();},5000);},
    leave:()=>{serial++;window.clearInterval(timer);},
  });
})();
