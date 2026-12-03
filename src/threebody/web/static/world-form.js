/* Form values adapt to the existing frozen WorldInputs schema. */
(function(){
  'use strict';
  const gasLabels={nitrogen:'氮气',oxygen:'氧气',carbon_dioxide:'二氧化碳',water_vapor:'水蒸气',
    argon:'氩',nitrogen_dioxide:'二氧化氮',methane:'甲烷',sulfur_dioxide:'二氧化硫',
    hydrogen:'氢气',helium:'氦',ammonia:'氨'};
  const materialLabels={basaltic_silicate:'玄武质硅酸盐',granitic_silicate:'花岗质硅酸盐',
    iron_nickel:'铁镍',sulfur_compounds:'硫化合物',water_ice:'水冰'};
  const envFields=[
    ['rotation_rate_rad_s','自转角速度（rad/s）',0,1],
    ['bond_albedo','反照率',0,1],['emissivity','发射率',0,1],
    ['initial_surface_temperature_k','初始地表温度（K）',1],
    ['initial_air_temperature_k','初始空气温度（K）',1],
    ['initial_rock_temperature_k','初始岩层温度（K）',1],
    ['internal_heat_flux_w_m2','内热通量（W/m²）',0],
    ['initial_surface_liquid_water_kg_m2','初始液水（kg/m²）',0],
    ['initial_surface_ice_kg_m2','初始冰（kg/m²）',0],
  ];
  const G=6.67430e-11;
  const sections=[
    ['orbit','恒星和行星'],['environment','大气、水和热力'],
    ['terrain','地形与推演'],
  ];
  const create=tag=>document.createElement(tag);
  function generator(seed){
    let state=seed>>>0;
    return ()=>{
      state=(state+0x6D2B79F5)>>>0;
      let x=Math.imul(state^(state>>>15),state|1);
      x^=x+Math.imul(x^(x>>>7),x|61);
      return ((x^(x>>>14))>>>0)/4294967296;
    };
  }
  function bind(host,readDraft,notice){
    const list=new Map(),groups=new Map();
    const advancedKeys=[['orbit','initial_state'],['env','environment'],['terrain','terrain'],
      ['simulation','simulation']];
    function field(group,id,label,read,write,min,max=undefined,delta=.15){
      const node=create('div'),caption=create('label'),input=create('input');
      node.className='world-form-field';caption.textContent=label;input.type='number';
      input.id='wf-'+id;input.step='any';input.required=true;
      if(min!==undefined)input.min=String(min);
      if(max!==undefined)input.max=String(max);
      caption.append(input);
      const detail=create('details'),summary=create('summary'),lockLabel=create('label'),lock=create('input');
      summary.textContent='随机范围与锁定';lockLabel.textContent='锁定此值';lock.type='checkbox';
      lockLabel.prepend(lock);
      const range=(name)=>{
        const tag=create('label'),bound=create('input');tag.textContent=name;
        bound.type='number';bound.step='any';tag.append(bound);detail.append(tag);return bound;
      };
      detail.append(summary,lockLabel);
      const lower=range('随机下限'),upper=range('随机上限');
      node.append(caption,detail);groups.get(group).append(node);
      list.set(id,{group,input,lower,upper,lock,read,write,min,max,delta});
    }
    for(const [id,label] of sections){
      const section=create('fieldset'),heading=create('legend'),grid=create('div');
      heading.textContent=label;grid.className='world-controls';groups.set(id,grid);
      section.append(heading,grid);host.append(section);
      const roll=create('button');roll.type='button';roll.textContent='按范围重抽本组';
      roll.onclick=()=>{
        const draw=generator((Number(document.querySelector('#formal-seed').value)+ ++rerollCount)>>>0);
        try{
          const updates=[];
          for(const f of list.values())if(f.group===id&&!f.lock.checked){
            const lo=f.lower.valueAsNumber,hi=f.upper.valueAsNumber;
            if(!Number.isFinite(lo)||!Number.isFinite(hi)||lo>hi||
              (f.min!==undefined&&lo<f.min)||(f.max!==undefined&&hi>f.max))
              throw Error('请检查随机范围的上下限');
            updates.push({field:f,lo,hi,value:lo+(hi-lo)*draw()});
          }
          if(id==='environment'){
            for(const group of [gasLabels,materialLabels]){
              const fields=Object.keys(group).map(key=>list.get(key));
              const sampled=updates.filter(x=>fields.includes(x.field));
              const available=1-fields.filter(f=>f.lock.checked).reduce((sum,f)=>
                sum+f.input.valueAsNumber,0);
              const sumBound=key=>sampled.reduce((sum,x)=>sum+x[key],0);
              if(available<sumBound('lo')-1e-10||available>sumBound('hi')+1e-10)
                throw Error('锁定值与随机范围无法同时满足组成合计为 1');
              let left=-1,right=1;
              const clamp=(x,d)=>Math.max(x.lo,Math.min(x.hi,x.value+d));
              for(let i=0;i<60;i++){
                const shift=(left+right)/2;
                const total=sampled.reduce((sum,x)=>sum+clamp(x,shift),0);
                if(total<available)left=shift;else right=shift;
              }
              for(const x of sampled)x.value=clamp(x,(left+right)/2);
            }
          }
          for(const {field,value} of updates)field.input.value=String(value);
          notice('已按范围重抽。重新预览可检查分数归一化与科学约束。');
        }catch(e){notice(e.message);}
      };
      section.append(roll);
    }
    let rerollCount=0;
    for(let index=0;index<4;index++){
      const label=index===3?'行星':('恒星 '+(index+1));
      field('orbit','mass-'+index,label+'质量（kg）',v=>v.initial_state.bodies[index].mass_kg,
        (v,n)=>{v.initial_state.bodies[index].mass_kg=n;},1);
      field('orbit','radius-'+index,label+'半径（m）',v=>v.initial_state.bodies[index].radius_m,
        (v,n)=>{v.initial_state.bodies[index].radius_m=n;},1);
      if(index!==3)field('orbit','luminosity-'+index,label+'光度（W）',
        v=>v.initial_state.bodies[index].properties.luminosity_w,
        (v,n)=>{v.initial_state.bodies[index].properties.luminosity_w=n;},1);
    }
    for(const [key,label] of Object.entries(materialLabels))field('environment',key,label+'质量比例',
      v=>v.environment.material_profile.components.find(x=>x.material_id===key)?.mass_fraction??0,
      (v,n)=>v.environment.material_profile.components.push({material_id:key,mass_fraction:n}),0,1);
    for(const [key,label] of Object.entries(gasLabels))field('environment',key,label+'摩尔比例',
      v=>v.environment.atmosphere.mole_fractions[key],
      (v,n)=>{v.environment.atmosphere.mole_fractions[key]=n;},0,1);
    for(const [key,label,min,max] of envFields)field('environment',key,label,v=>v.environment[key],
      (v,n)=>{v.environment[key]=n;},min,max);
    for(let axis=0;axis<3;axis++)field('environment','axis-'+axis,'自转轴 '+['X','Y','Z'][axis],
      v=>v.environment.rotation_axis[axis],(v,n)=>{v.environment.rotation_axis[axis]=n;},-1,1);
    field('environment','pressure','初始参考气压（Pa）',
      v=>v.environment.atmosphere.column_mass_kg_m2*v.environment.surface_gravity_m_s2,
      (v,n)=>{v.environment.atmosphere.column_mass_kg_m2=n;},0);
    field('terrain','relief','地形起伏上限（m）',v=>v.terrain.relief_m,
      (v,n)=>{v.terrain.relief_m=n;},1,100000);
    field('terrain','shape','地形形状指数',v=>v.terrain.terrain_shape_exponent,
      (v,n)=>{v.terrain.terrain_shape_exponent=n;},.5,1.5);
    field('terrain','duration','推演时长（s）',v=>v.simulation.time.end_time_s,
      (v,n)=>{v.simulation.time.end_time_s=n;},60,315576000);
    field('terrain','sampling','输出采样间隔（s）',v=>v.simulation.time.output_interval_s,
      (v,n)=>{v.simulation.time.output_interval_s=n;},1,21600);
    const advanced=document.querySelector('#formal-use-advanced');
    function sync(v){
      for(const [id,key] of advancedKeys)document.querySelector('#formal-'+id).value=
        JSON.stringify(v[key],null,2);
    }
    function hydrate(v,keep=false){
      const lockedGroups={orbit:document.querySelector('#formal-lock-orbit').checked,
        environment:document.querySelector('#formal-lock-env').checked};
      for(const f of list.values()){
        if(keep&&(f.lock.checked||lockedGroups[f.group]))continue;
        const value=f.read(v),padding=Math.abs(value)*f.delta;
        f.input.value=String(value);
        f.lower.value=String(Math.max(f.min??-Infinity,value-padding));
        f.upper.value=String(Math.min(f.max??Infinity,value+padding));
      }
      sync(v);
    }
    async function resolve(){
      const v=structuredClone(readDraft());
      if(advanced.checked){
        for(const [id,key] of advancedKeys)v[key]=JSON.parse(document.querySelector('#formal-'+id).value);
        return v;
      }
      v.environment.material_profile.components=[];
      for(const [id,f] of list.entries()){
        if(!f.input.checkValidity()){
          f.input.reportValidity();throw Error('参数无效 · '+id);
        }
        f.write(v,f.input.valueAsNumber);
      }
      const p=v.initial_state.bodies[3],env=v.environment;
      env.planet_radius_m=p.radius_m;env.surface_gravity_m_s2=G*p.mass_kg/(p.radius_m**2);
      env.atmosphere.column_mass_kg_m2/=env.surface_gravity_m_s2;
      const norm=Math.hypot(...env.rotation_axis);
      if(!norm)throw Error('自转轴不能为零');
      env.rotation_axis=env.rotation_axis.map(x=>x/norm);
      if(v.orbit_source_run_id){
        // The archived initial-state hash depends on exact original values.
        env.rotation_axis=[...p.properties.rotation_axis_inertial_unit??env.rotation_axis];
        env.rotation_rate_rad_s=p.properties.rotation_rate_rad_s??env.rotation_rate_rad_s;
      }else{
        p.properties.rotation_axis_inertial_unit=[...env.rotation_axis];
        p.properties.rotation_rate_rad_s=env.rotation_rate_rad_s;
      }
      for(const values of [Object.values(env.atmosphere.mole_fractions),
        env.material_profile.components.map(x=>x.mass_fraction)]){
        const sum=values.reduce((a,b)=>a+b,0);
        if(Math.abs(sum-1)>1e-9)throw Error('大气摩尔比例和物质质量比例分别需要合计为 1');
      }
      env.material_profile.components=env.material_profile.components.filter(x=>x.mass_fraction>0);
      const old=readDraft().initial_state.bodies;
      if(v.initial_state.bodies.some((body,i)=>body.mass_kg!==old[i].mass_kg)){
        const mass=v.initial_state.bodies.reduce((sum,body)=>sum+body.mass_kg,0);
        for(const key of ['position_m','velocity_mps']){
          const center=[0,1,2].map(axis=>v.initial_state.bodies.reduce(
            (sum,body)=>sum+body.mass_kg*body[key][axis],0)/mass);
          for(const body of v.initial_state.bodies)body[key]=body[key].map((value,i)=>value-center[i]);
        }
      }
      const requested=v.simulation.time,original=readDraft().simulation.time;
      if(requested.end_time_s!==original.end_time_s||
        requested.output_interval_s!==original.output_interval_s)
        v.simulation=await window.ThreeBodyWeb.post('/api/v1/worlds/plan',{
          duration_s:requested.end_time_s,output_interval_s:requested.output_interval_s});
      v.generation_provenance={...v.generation_provenance,form_rerolls:rerollCount};
      sync(v);return v;
    }
    return {hydrate,resolve};
  }
  window.ThreeBodyWorldForm=Object.freeze({bind});
})();
