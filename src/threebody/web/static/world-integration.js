/* The formal observer uses the exact same archive context as Game. */
(function(){
  'use strict';
  const web=window.ThreeBodyWeb;
  const initial=new URLSearchParams(location.search);
  const worldPage=document.querySelector('#page-worlds');
  const surfacePage=document.querySelector('#page-surface');
  const panel=document.createElement('section');
  panel.className='panel';
  panel.innerHTML=`
    <details id="formal-wizard"><summary>创建正式世界</summary>
      <div class="world-controls">
        <label>世界 ID <input id="formal-id" value="my-formal-world" maxlength="64"></label>
        <label>显示名称 <input id="formal-name" value="我的三体星" maxlength="100"></label>
        <label>随机种子 <input id="formal-seed" type="number" min="0" max="4294967295" value="20261117"></label>
        <label>候选序号 <input id="formal-candidate" type="number" min="0" max="10000" value="0"></label>
        <label>推演档位 <select id="formal-mode"><option value="quick">快速游戏 · 60 秒</option>
          <option value="standard">标准世界 · 7 天</option><option value="science">高级科学 · 1 年</option></select></label>
        <label>初态预设 <select id="formal-profile"><option value="random">随机三体</option>
          <option value="temperate">类地岩石</option><option value="arid">干旱荒原</option>
          <option value="ice">冰封初态</option><option value="hot">高温初态</option>
          <option value="vacuum">无大气岩石</option><option value="dense">浓厚大气</option></select></label>
      </div>
      <details><summary>高级随机范围</summary>
        <label>生成器配置 JSON <textarea id="formal-generator" spellcheck="false"></textarea></label>
      </details>
      <p id="formal-import-status" hidden></p>
      <label id="formal-import-option" hidden><input id="formal-reuse-orbit" type="checkbox">
        配置兼容时复用已验证的 M5A 轨道</label>
      <button id="formal-draft" type="button">生成可复现参数</button>
      <div id="formal-editors" hidden>
        <label><input type="checkbox" id="formal-lock-orbit"> 重抽时锁定初态</label>
        <label><input type="checkbox" id="formal-lock-env"> 重抽时锁定环境</label>
        <div id="formal-fields"></div>
        <button id="formal-preview" type="button">预览最终解析值</button>
        <label><input id="formal-use-advanced" type="checkbox"> 提交高级 JSON 编辑结果</label>
        <details><summary>高级：恒星、行星与初始轨道（SI）</summary>
          <label>初态 JSON <textarea id="formal-orbit" spellcheck="false"></textarea></label>
        </details>
        <details><summary>物质、大气、水体、自转与热环境（SI）</summary>
          <label>集成环境 JSON <textarea id="formal-env" spellcheck="false"></textarea></label>
        </details>
        <details><summary>地形与推演计划</summary>
          <label>地形 JSON <textarea id="formal-terrain" spellcheck="false"></textarea></label>
          <label>推演设置 JSON <textarea id="formal-simulation" spellcheck="false"></textarea></label>
        </details>
        <button id="formal-submit" type="button">冻结并启动科学推演</button>
      </div>
      <p id="formal-create-status" role="status"></p>
    </details>`;
  worldPage.querySelector('.page-title').after(panel);

  const observer=document.createElement('section');
  observer.className='panel';
  observer.innerHTML=`
    <h3>正式世界观察</h3>
    <div class="actions">
      <button id="surface-formal" type="button" aria-pressed="true">正式观察</button>
      <button id="surface-experiment" type="button" aria-pressed="false">参数实验</button>
    </div>
    <form id="formal-observer">
      <div class="world-controls">
        <label>归档运行 <select id="surface-run"></select></label>
        <label>物理时间（s）<input id="surface-time" type="number" step="any"></label>
        <label>纬度（°）<input id="surface-lat" type="number" min="-89.9" max="89.9" step="any" value="0"></label>
        <label>经度（°）<input id="surface-lon" type="number" min="-180" max="180" step="any" value="0"></label>
        <label>光学观测海拔（m）<input id="surface-height" type="number" min="-100000" max="100000" step="any" value="2"></label>
        <label>视线仰角（°）<input id="surface-elevation" type="number" min="-77" max="77" step="any" value="0"></label>
        <label>视线方位（°）<input id="surface-azimuth" type="number" min="-180" max="180" step="any" value="0"></label>
      </div>
      <button type="submit">查询归档</button>
      <a id="surface-world-detail" href="#/game-worlds">返回游戏世界详情</a>
      <canvas id="formal-ground" width="960" height="450" hidden></canvas>
      <p id="formal-observe-status" role="status"></p>
      <dl id="formal-observe-data"></dl>
    </form>`;
  surfacePage.querySelector('.page-title').after(observer);
  const experiment=surfacePage.querySelector('.planet-exploration');
  const gallery=surfacePage.querySelector('.surface-gallery');
  const lookup=id=>document.getElementById(id);
  const input=(id)=>lookup(id).value;
  const display=(id,value)=>{lookup(id).textContent=value;};
  const surfaceSelect=lookup('surface-run');
  let ground=null, worlds=[], loading=false, draft=null, observing=true, serial=0;
  let picked=initial.get('run')??null;
  const contextKeys=['t_s','latitude_deg','longitude_deg','observer_height_m',
    'view_elevation_deg','view_azimuth_deg'];
  const observerFields=['surface-time','surface-lat','surface-lon','surface-height',
    'surface-elevation','surface-azimuth'];
  for(const [i,key] of contextKeys.entries())if(initial.has(key))lookup(observerFields[i]).value=initial.get(key);
  const choice=()=>worlds.find(row=>row.run_id===picked);
  function pick(run,{reset=false}={}){
    picked=run;
    if(run)surfaceSelect.value=run;
    const entry=choice();
    if(reset||!input('surface-time'))lookup('surface-time').value=entry?.coverage_s?.[0]??'';
    if(entry?.coverage_s){
      lookup('surface-time').min=entry.coverage_s[0];
      lookup('surface-time').max=entry.coverage_s[1];
    }else{lookup('surface-time').removeAttribute('min');lookup('surface-time').removeAttribute('max');}
    const params=new URLSearchParams({run:run??''});
    for(const [i,key] of contextKeys.entries())if(input(observerFields[i]))params.set(key,input(observerFields[i]));
    lookup('surface-world-detail').href='/?'+params+'#/game-worlds';
  }
  async function refresh(){
    if(loading)return;
    loading=true;
    try{
      worlds=(await web.get('/api/v1/worlds/catalog')).worlds.filter(row=>row.can_enter_game);
      surfaceSelect.replaceChildren(...worlds.map(row=>new Option(row.name,row.run_id)));
      pick(worlds.some(w=>w.run_id===picked)?picked:worlds[0]?.run_id);
    }catch(e){display('formal-observe-status',e.message);}
    finally{loading=false;}
  }
  function mode(formal){
    observing=formal;
    lookup('formal-observer').hidden=!formal;
    if(experiment)experiment.hidden=formal;
    if(gallery)gallery.hidden=formal;
    lookup('surface-formal').setAttribute('aria-pressed',String(formal));
    lookup('surface-experiment').setAttribute('aria-pressed',String(!formal));
  }
  const fmt=(v)=>typeof v==='number'?v.toPrecision(6):v??'不可用';
  const fields={surface_temperature:'地表温度',air_temperature:'空气温度',surface_pressure:'当前气压',
    eastward_wind:'东向风',
    northward_wind:'北向风',cloud_fraction:'云量',precipitation_rate:'降水',liquid_water:'液态水',
    ice:'地表冰',water_vapor:'水蒸气柱',supercritical_water:'超临界水柱',magma_fraction:'熔融比例'};
  async function observe(){
    const id=++serial,entry=choice(),data=lookup('formal-observe-data');
    data.replaceChildren();lookup('formal-ground').hidden=true;
    if(!entry?.can_enter_game){display('formal-observe-status','该运行还没有经过验证的可玩时间范围。');return;}
    const params=new URLSearchParams(contextKeys.map((key,i)=>[key,input(observerFields[i])]));
    display('formal-observe-status','正在查询正式世界…');
    try{
      const response=await web.get('/api/v1/worlds/'+encodeURIComponent(entry.run_id)+'/observe?'+params);
      if(id!==serial||!observing)return;
      const {readiness,scenario,environment,bodies}=response;
      if((initial.get('run')===entry.run_id&&initial.get('terrain')&&
        initial.get('terrain')!==readiness.terrain_contract_sha256)||
        (initial.get('run')===entry.run_id&&initial.get('result')&&
        initial.get('result')!==readiness.environment_result_sha256)){
        throw Error('链接中的归档身份已经变化，请从世界目录重新进入。');
      }
      const add=(key,value)=>{
        const dt=document.createElement('dt'),dd=document.createElement('dd');
        dt.textContent=key;
        if(value instanceof Node)dd.append(value);else dd.textContent=value;
        data.append(dt,dd);
      };
      const planet=bodies.bodies.find(body=>body.id==='planet-1');
      add('物理时间与位置',`${params.get('t_s')} s · ${params.get('latitude_deg')}°, ${params.get('longitude_deg')}°`);
      add('行星质量、半径和表面重力',`${fmt(planet.mass_kg)} kg · ${fmt(planet.radius_m)} m · ${fmt(scenario.gravity_m_s2)} m/s²`);
      add('地形参数',`种子 ${scenario.parameters.seed} · 起伏 ${scenario.parameters.relief_m} m · 指数 ${scenario.parameters.terrain_shape_exponent}`);
      const geology=scenario.terrain_model?.geology_profile;
      if(geology){
        add('冻结地貌诊断',geology.model+' · '+geology.window_s.join('–')+' s');
        add('潮汐无量纲指标 η',`RMS ${fmt(geology.tide.eta_rms)} · 采样峰值 ${fmt(geology.tide.eta_max)}`);
        add('归档热循环',`最大同地 P95−P05 ${fmt(geology.thermal.max_local_p95_minus_p05_k)} K`);
        add('程序形态先验',`断裂 ${fmt(geology.indices.fracture)} · 崎岖 ${fmt(geology.indices.ruggedness)}`);
      }
      add('地表物质组成先验',scenario.environment_material_profile.components.map(m=>m.material_id+' '+fmt(m.mass_fraction*100)+'%').join(' · '));
      add('参考气压与地表初始水库存',fmt(scenario.gravity_m_s2*scenario.parameters.atmosphere_mass_kg/(4*Math.PI*scenario.radius_m**2))+' Pa · '+fmt(scenario.parameters.surface_water_kg)+' kg');
      add('大气摩尔比例',Object.entries(environment.gas_mole_fractions).map(([gas,v])=>gas+' '+fmt(v*100)+'%').join(' · '));
      for(const [key,value] of Object.entries(environment.fields))if(fields[key])
        add(fields[key],`${fmt(value.value)} ${value.unit} [${value.quality}]`);
      const columnRoute='/api/v1/environment/'+encodeURIComponent(entry.run_id)+'/atmosphere';
      const columnParams=new URLSearchParams();
      for(const key of ['t_s','latitude_deg','longitude_deg'])columnParams.set(key,params.get(key));
      void web.get(columnRoute+'?'+columnParams).then(profile=>{
        if(id!==serial||!observing)return;
        if(profile.terrain_sha256!==readiness.terrain_contract_sha256||
           profile.environment_sha256!==readiness.environment_result_sha256)return;
        add('垂直大气诊断',profile.column.quality+' · '+profile.model);
        const layers=profile.column.layers;
        for(const layer of layers.filter((_,i)=>i%7===0||i===layers.length-1)){
          const ratios=Object.entries(layer.saturation).map(([key,value])=>key+' S='+fmt(value.S));
          add('离地 '+fmt(layer.z_m)+' m',
            fmt(layer.P_Pa)+' Pa · '+fmt(layer.T_K)+' K · '+ratios.join('　'));
        }
        const cloud=profile.cells[profile.cell_id];
        add('水云诊断',cloud.quality+(cloud.species_candidate?' · '+cloud.species_candidate+
          ' · '+fmt(cloud.bottom_agl_m)+'–'+fmt(cloud.top_agl_m)+' m':''));
        for(const wind of profile.wind.levels){
          add('风层 '+fmt(wind.z_m)+' m',wind.quality+
            (wind.u_m_s===null?'':' · 东 '+fmt(wind.u_m_s)+' / 北 '+fmt(wind.v_m_s)+' m/s'));
        }
        add('云场来源',profile.cloud_field_sha256);
      }).catch(()=>{if(id===serial&&observing)add('垂直大气诊断','UNAVAILABLE')});
      const spectrumRoute='/api/v1/environment/'+encodeURIComponent(entry.run_id)+'/spectrum';
      const spectrumParams=new URLSearchParams(columnParams);
      for(const [short,full] of [['height_m','observer_height_m'],['elevation_deg','view_elevation_deg'],['azimuth_deg','view_azimuth_deg']])spectrumParams.set(short,params.get(full));
      void web.get(spectrumRoute+'?'+spectrumParams).then(data=>{
        if(id!==serial||!observing||data.source.environment_sha256!==readiness.environment_result_sha256)return;
        add('动态化学',data.dynamic_chemistry.quality+' · '+data.archive_model);
        const liquid=data.surface_liquid;
        add('归档地表液态水',fmt(liquid.archived_water_kg_m2)+' kg/m² · '+liquid.pure_water_reference.quality);
        const properties=liquid.pure_water_reference.properties;
        if(properties)add('饱和纯水物性',fmt(properties.density_kg_m3)+' kg/m³ · '+fmt(properties.viscosity_pa_s)+' Pa·s');
        for(const phase of data.phase_diagnostics.filter(phase=>phase.ratio>=1)){
          add(phase.species+' '+phase.phase+' 饱和诊断',
            '离地 '+fmt(phase.height_m)+' m · S='+fmt(phase.ratio)+' · '+phase.quality);
        }
        const spectrum=data.optics;
        add('分层可见光谱',spectrum.quality+' · '+spectrum.model);
        for(const star of spectrum.stars??[]){
          const bins=star.direct_w_m2_per_bin.reduce((sum,bin)=>sum+bin,0);
          add(star.id,fmt(star.elevation_deg)+'° · 可见直射 '+fmt(bins)+' W/m²');
        }
        const link=document.createElement('a');link.href=spectrumRoute+'?'+spectrumParams;
        link.textContent='逐波段光谱与来源数据';add('光谱数据',link);
      }).catch(()=>{if(id===serial&&observing)add('分层可见光谱','UNAVAILABLE')});
      add('天气与水相',`${environment.weather.state} · ${environment.weather.precipitation_phase} · ${environment.water_phase_regime}`);
      const optics=environment.atmospheric_optics_v3;
      if(optics){
        for(const star of optics.stars){
          const [e,u,n]=star.direction_local;
          add(star.id,`高度 ${fmt(Math.asin(u)*180/Math.PI)}° · 方位 ${fmt((Math.atan2(e,n)*180/Math.PI+360)%360)}° · 距离 ${fmt(star.distance_m)} m · 角半径 ${fmt(star.angular_radius_rad)} rad · 直达可见辐照 ${fmt(star.disk_integrated_visible_irradiance_w_m2)} W/m²`);
        }
        add('光学来源与质量',optics.optics_sha256+' · '+optics.status+' · '+optics.warnings.join(' / '));
      }
      add('初态 SHA-256',readiness.initial_state_sha256);
      add('环境结果 SHA-256',readiness.environment_result_sha256);
      add('地形契约 SHA-256',readiness.terrain_contract_sha256);
      const canvas=lookup('formal-ground');
      canvas.hidden=false;
      try{
        if(!ground)ground=window.createPlanetGround(canvas);
        const water=environment.fields.liquid_water?.value??0;
        const ice=environment.fields.ice?.value??0;
        ground.load({...scenario,atmospheric_optics_v3:optics,
          water_surface_visible:scenario.water_surface_visible&&(water>0||ice>0),
          observer_temperature_proxy_k:environment.fields.surface_temperature?.value,
          visualization:{...scenario.visualization,terrain_vertical_exaggeration:1}});
      }catch{canvas.hidden=true;}
      display('formal-observe-status',readiness.name+' · 已验证正式归档');
      pick(entry.run_id);
    }catch(e){if(id===serial)display('formal-observe-status',e.message);}
  }
  surfaceSelect.onchange=()=>{pick(surfaceSelect.value,{reset:true});void observe();};
  lookup('formal-observer').onsubmit=event=>{event.preventDefault();void observe();};
  lookup('surface-formal').onclick=()=>{mode(true);void observe();};
  lookup('surface-experiment').onclick=()=>mode(false);
  let importSource=null;
  if(initial.has('import')){
    lookup('formal-wizard').open=true;
    const message=lookup('formal-import-status');
    message.hidden=false;message.textContent='正在核验历史初态…';
    web.get('/api/v1/worlds/'+encodeURIComponent(initial.get('import'))+'/import-source')
      .then(source=>{
        importSource=source;
        lookup('formal-seed').value=source.initial_state.seed;
        lookup('formal-import-option').hidden=!source.orbit_source_run_id;
        message.textContent='将采用 '+source.run_id+' 的初态。请显式选择并核对新环境预设。';
      }).catch(e=>{message.textContent='历史初态不可用：'+e.message;});
  }
  const worldForm=window.ThreeBodyWorldForm.bind(lookup('formal-fields'),()=>draft,
    message=>display('formal-create-status',message));
  lookup('formal-preview').onclick=async()=>{
    if(!draft)return;
    try{
      const resolved=await worldForm.resolve();
      display('formal-create-status','解析值已更新 · 重力 '+fmt(resolved.environment.surface_gravity_m_s2)+
        ' m/s² · 推演 '+fmt(resolved.simulation.time.end_time_s)+' s');
    }catch(e){display('formal-create-status',e.message);}
  };
  lookup('formal-draft').onclick=async()=>{
    const button=lookup('formal-draft');button.disabled=true;
    try{
      const previous=draft;
      const request={name:input('formal-name'),world_id:input('formal-id'),
        seed:Number(input('formal-seed')),candidate_index:Number(input('formal-candidate')),
        mode:input('formal-mode'),profile:input('formal-profile')};
      if(input('formal-generator').trim())request.generator_config=JSON.parse(input('formal-generator'));
      draft=await web.post('/api/v1/worlds/draft',request);
      if(importSource){
        const original=structuredClone(importSource.initial_state);
        draft.initial_state=original;
        const planet=original.bodies[3],env=draft.environment;
        const oldGravity=env.surface_gravity_m_s2;
        env.planet_radius_m=planet.radius_m;
        env.surface_gravity_m_s2=6.67430e-11*planet.mass_kg/(planet.radius_m**2);
        env.atmosphere.column_mass_kg_m2*=oldGravity/env.surface_gravity_m_s2;
        env.world_seed=original.seed;
        env.rotation_axis=planet.properties.rotation_axis_inertial_unit??env.rotation_axis;
        env.rotation_rate_rad_s=planet.properties.rotation_rate_rad_s??env.rotation_rate_rad_s;
        draft.generation_provenance={...draft.generation_provenance,imported_from:importSource.run_id};
        const reuse=lookup('formal-reuse-orbit').checked;
        if(reuse){
          draft.simulation=structuredClone(importSource.simulation);
          draft.orbit_source_run_id=importSource.orbit_source_run_id;
        }
        if(request.profile==='random')throw Error('请为历史初态选择明确的环境预设后重新生成');
      }
      if(!input('formal-generator').trim())
        lookup('formal-generator').value=JSON.stringify(draft.generation_provenance.generator_config,null,2);
      worldForm.hydrate(draft,!!previous);
      lookup('formal-editors').hidden=false;
      display('formal-create-status','可查看并编辑已解析值。');
    }catch(e){display('formal-create-status',e.message);}finally{button.disabled=false;}
  };
  lookup('formal-submit').onclick=async()=>{
    if(!draft)return;
    const button=lookup('formal-submit');button.disabled=true;
    try{
      const body={...await worldForm.resolve(),world_id:input('formal-id'),name:input('formal-name')};
      const response=await web.post('/api/v1/worlds/definitions',body);
      picked=response.definition.run_id;
      display('formal-create-status','已冻结 '+picked+' · '+response.readiness.state);
      location.hash='/game-worlds?'+new URLSearchParams({run:picked});
    }catch(e){display('formal-create-status',e.message);}finally{button.disabled=false;}
  };
  const orbitLink=document.createElement('a');orbitLink.textContent='正式地表观察';orbitLink.href='#/surface';
  document.querySelector('.shared-timeline').append(orbitLink);
  orbitLink.onclick=()=>{
    const run=document.querySelector('#observe-run-id').value;
    const entry=worlds.find(row=>row.run_id===run);
    if(entry){
      pick(run,{reset:true});
      const time=web.getState('physicalTime_s');
      if(entry.coverage_s&&time>=entry.coverage_s[0]&&time<=entry.coverage_s[1])
        lookup('surface-time').value=time;
    }
    mode(true);
  };
  mode(true);
  web.onRoute('surface',{enter:()=>{if(observing)void refresh().then(observe);}});
})();
