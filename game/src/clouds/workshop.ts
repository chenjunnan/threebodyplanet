import cloudShapes from '../../../src/threebody/web/static/cloud_shapes_48.json';
import speciesRegistry from '../../../src/threebody/web/static/species_registry_20.json';
import {cloudNoiseGLSL} from './noise';

const fragment=`#version 300 es
precision highp float;
out vec4 color;
uniform vec2 uResolution;
uniform vec4 uShape;
uniform vec4 uDetail;
uniform vec3 uCamera;
uniform int uModel;
uniform int uPreset;
${cloudNoiseGLSL}
float oval(vec3 p,vec3 r){return (length(p/r)-1.)*min(r.x,min(r.y,r.z));}
float layer(vec3 p,float z,float thickness){
 return max(abs(p.y-z)-thickness,length(p.xz/vec2(5.5,4.6))-.99);
}
float shape(vec3 p){
 int id=uPreset;
 float variant=fract(float(id)*.61803399),aspect=uShape.x,coverage=uShape.y;
 float base=uShape.z,thick=uShape.w;
 p.y-=base;
 vec3 n=vec3(cloudNoise(p*.58), cloudNoise(p*.7+22.),cloudNoise(p*.63-15.))-.5;
 p+=uDetail.y*n*vec3(.9,.32,.9);
 float d=8.;
 if(uModel<=3){
  float h=clamp(thick*3.6,.5,3.0);
  int groups=uModel==3?5:uModel==0?5:3;
  for(int i=0;i<5;i++){
   if(i>=groups)break;
   float phase=float(i)*2.4+variant*5.;
   float spread=(uModel==3?1.05:uModel==0?1.26:.39)*float(i);
   vec3 center=vec3(cos(phase)*spread,h*(.58+.16*sin(phase)),sin(phase)*spread);
   if(uModel==0)center.y+=.18*sin(float(i)+variant);
   float extension=(id==1?.57:id==2?1.15:id==3?1.45:1.);
   d=min(d,oval(p-center,vec3(.73+min(aspect,3.)*.27,h*extension*(.57+.14*cos(phase)),.76+coverage)));
  }
  d=max(d,.08-p.y);
  if(uModel==2){
   d=min(d,oval(p-vec3(.34,h*1.13,0),vec3(.98,h*.48,.77)));
   d=min(d,oval(p-vec3(id==7?1.05:.63,h*1.47,0),vec3(id==7?3.45:2.1,.34,1.57)));
  }
 }else if(uModel<=10){
  float h=clamp(thick*2.,.09,.72);
  if(uModel==7){
   d=min(layer(p,.4,.20),min(layer(p,1.13,.14),layer(p,1.82,.13)));
  }else if(uModel==9){
   vec3 q=p;q.x+=sin(p.z*.63)*.55;
   float m=abs(sin(4.*q.x+.45*sin(q.z*2.)))-(.18+.39*coverage);
   d=max(layer(q,1.1+sin(p.z*.9)*.36,h),m*.38);
  }else if(uModel==10){
   d=layer(p,.6*h+.46,h*.55);
   d=max(d,(cloudNoise(vec3(p.x*.55,1.0,p.z*.5))-.62)*.48);
  }else{
   float y=h+.23+(id==13?.58:id==22?.39:0.);
   d=layer(p,y,h);
   if(uModel==5||uModel==6){
    float gap=cloudNoise(vec3(p.xz*(uModel==6?1.36:.83),float(id)))-(.38+coverage*.4);
    d=max(d,gap*.92);
    if(id==21)d+=.08*sin(p.x*1.9);
   }
   if(uModel==8)d+=.085*sin(p.x*.8+p.z*.8);
   if(id==14)d+=.14*cloudNoise(p*2.+12.);
  }
 }else if(uModel<=19){
  if(uModel==11||uModel==12||uModel==13){
   // Curved strands, hooked tips and feather-like divergence.
   for(int i=0;i<6;i++){
    float fi=float(i),bend=sin(p.z*.7+.37*fi);
    float x=fi*.66-1.8+bend*(uModel==12?.91:.48);
    if(id==18)x+=.16*(fi-2.5)*p.z;
    if(uModel==12)x+=.33*max(0.,p.z)*max(0.,p.z);
    d=min(d,oval(vec3(p.x-x,p.y-(.54+.12*fi+.09*bend),p.z),vec3(uModel==13?.42:.17,.13,3.45)));
   }
  }else if(uModel==14){
   for(int i=0;i<4;i++){
    float j=float(i);
    d=min(d,oval(p-vec3(.16*j,.43+j*.38,.15*j),vec3(2.85-j*.48,.22-j*.034,1.39-j*.2)));
   }
  }else if(uModel==15){
   d=oval(p-vec3(0,.58,0),vec3(2.0,.65,1.85));
   d=max(d,.37+.56*exp(-dot(p.xz,p.xz)*.5)-p.y);
  }else if(uModel==16){
   d=oval(vec3(p.x,p.y-.64-.21*sin(p.z),p.z-.35),vec3(.79,.36,3.1));
   d+=max(0.,-p.z)*.5;
  }else if(uModel==17){
   d=max(layer(p,.45,.27),.32*abs(p.z-.33*sin(p.x))-.8);
  }else if(uModel==18){
   float ridges=abs(sin(p.z*1.92+.44*sin(p.x*.66)))-.55;
   d=max(layer(p,.57+.38*cos(p.z*1.17),.21),ridges*.44);
  }else{
   d=oval(p-vec3(0,.55,0),vec3(4.8,.30,.53));
  }
 }else if(uModel<=25){
  if(uModel==20){
   float curl=p.y-.68-.32*sin(p.x*2.2)+.08*cos(p.z);
   d=oval(vec3(p.x,.91*curl,p.z-.24*sin(p.x*2.2)),vec3(4.4,.24,1.05));
  }else if(uModel==21||uModel==22){
   float r=length(p.xz),a=atan(p.z,p.x);
   float theta=a+(uModel==22?-1.45:1.85)*log(max(.14,r));
   float bands=abs(sin(theta*(id==39?3.0:1.5)))-(.22+coverage*.35);
   d=max(layer(p,.47+.64*exp(-r*.24),.24),max(bands*.86,max((id==39?.84:.35)-r,r-4.6)));
  }else if(uModel==23){
   float curve=.36*sin(p.z*.67)+.38*exp(-p.z*p.z*.1);
   d=oval(vec3(p.x-curve,p.y-.66,p.z),vec3(1.01,.56,4.6));
  }else if(uModel==24){
   for(int i=0;i<5;i++){
    float j=float(i)-2.;
    d=min(d,oval(p-vec3(j*1.48,.86+.31*sin(j*3.),.75*sin(j*2.4)),vec3(.82,1.04,.91)));
   }
   d=min(d,oval(p-vec3(0,.43,0),vec3(4.5,.25,1.05)));
  }else{
   float bands=abs(sin(p.z*1.72))-.44;
   float gap=abs(sin(p.x*1.2+sin(p.z)))-.7;
   d=max(layer(p,.59,.25), max(bands*.35,gap*.53));
  }
 }else{
  if(uModel==26){
   d=oval(p-vec3(.47,.53,0),vec3(3.9,.82,3.54));
   d=max(d,(cloudNoise(p*vec3(.47,3.,.53))-.59)*.58);
  }else if(uModel==27){
   d=oval(vec3(p.x-.37*sin(p.z),p.y-.64-.39*sin(p.x),p.z),vec3(4.31,1.71,1.22));
   d=max(d,.05-p.y);
  }else if(uModel==28||uModel==30){
   float w=max(0.,p.y);
   float drift=uModel==30?.43*w*w:.58*p.x;
   d=oval(vec3(p.x-drift,p.y-.97,p.z-.14*w),vec3(uModel==30?.59:3.8,uModel==30?1.65:.49,1.01+.28*w));
  }else if(uModel==31){
   d=layer(p,.59+sin(p.x*.65)*.31,.32);
   d=max(d,(p.x-4.)*.22);
  }else if(uModel==32){
   d=min(oval(p-vec3(.2,.68,0),vec3(2.6,.12,1.71)),layer(p,1.14,.07));
  }else if(uModel==33){
   d=min(oval(p-vec3(-1.,.42,0),vec3(3.8,.3,2.6)),layer(p,1.44,.105));
  }else {
   d=layer(p,.61+.2*sin(p.x),uModel==29?.68:.19);
   d+=.11*cloudNoise(p*1.3+variant);
  }
 }
 float smoothShape=(uModel==14||uModel==19||uModel==11||uModel==12)?.43:1.;
 float erosion=(cloudFbm(p*vec3(1.66,2.5,1.66)+float(id)*1.58)-.44)*uDetail.x*smoothShape;
 return (1.-smoothstep(-.064,.075+uDetail.z*.17,d+erosion))*(.45+.65*coverage);
}
void main(){
 vec2 q=(2.*gl_FragCoord.xy-uResolution)/uResolution.y;
 vec3 aim=vec3(0.,uShape.z+.75,0.);
 vec3 forward=normalize(aim-uCamera),right=normalize(cross(forward,vec3(0,1,0)));
 vec3 up=cross(right,forward);
 vec3 direction=normalize(forward+q.x*right*.51+q.y*up*.51);
 vec3 sun=normalize(vec3(-.62,.76,-.48));
 float day=smoothstep(-.14,.7,direction.y);
 vec3 sky=mix(vec3(.63,.74,.83),vec3(.115,.30,.57),day);
 sky+=vec3(.44,.35,.21)*pow(max(0.,dot(direction,sun)),30.);
 float groundHit=(uShape.z*.45-.64-uCamera.y)/direction.y;
 if(groundHit>0.&&direction.y<-.025){
  vec3 g=uCamera+direction*groundHit;
  float rock=cloudFbm(g*.55)+.16*cloudNoise(g*6.0);
  sky=mix(vec3(.25,.207,.17),vec3(.55,.46,.35),rock);
  float distant=radians(atan(direction.x,-direction.z)*57.29578);
  float ridge=cloudNoise(vec3(distant*36.,2.,.13))*.07-.065;
  if(direction.y>-.19&&direction.y<ridge)
   sky=mix(sky,vec3(.22,.27,.34),.3+cloudNoise(g*.045)*.5);
  sky=mix(sky,vec3(.58,.67,.75),1.-exp(-groundHit*.013));
 }
 float start=3.,end=21.;
 if(direction.y<-.025&&groundHit>0.)end=min(end,groundHit);
 if(end<=start){color=vec4(sky,1);return;}
 vec3 sum=vec3(0);float trans=1.,ds=(end-start)/80.;
 for(int i=0;i<80;i++){
  vec3 p=uCamera+direction*(start+(float(i)+.5)*ds);
  float den=shape(p);
  if(den>.002){
   float shade=max(0.,shape(p+sun*.26)-shape(p+sun*.65));
   float light=exp(-1.35*(shape(p+sun*.52)+shape(p+sun*1.07)))*.78;
   vec3 ambient=vec3(.29,.39,.53),direct=vec3(1.0,.93,.83);
   if(uPreset>=41&&uPreset<=45){ambient=vec3(.41,.31,.235);direct=vec3(.91,.73,.53);}
   float alpha=1.-exp(-den*ds*2.1*(uPreset==47?.26:1.));
   sum+=trans*alpha*(ambient+direct*(light+shade*.27));
   trans*=1.-alpha;
   if(trans<.018)break;
  }
 }
 color=vec4(pow(clamp(sum+trans*sky,0.,1.),vec3(.85)),1.);
}`;

const models=[
 'cellular','tower','tower_anvil','clustered_towers','sheet','broken_sheet','cellular_sheet',
 'stacked_sheet','global_sheet','aligned_bands','veil','filament','hook_filament','dense_filament',
 'lens_stack','terrain_cap','terrain_banner','terrain_fill','wave_bands','roll','billow','spiral',
 'curved_bands','front_band','clustered_band','cellular_bands','clustered_sheet','advecting_wall',
 'plume','global_veil','buoyant_plume','advected_sheet','lens_veil','stacked_veil',
];
export function startWorkshop(root:HTMLElement){
 root.innerHTML=`<main class="cloud-workshop"><canvas aria-label="云形态渲染"></canvas>
 <section><a href="/game/">返回 Game</a><h1>云系工坊</h1><span>ART_PREVIEW · 美术预览</span>
 <label>云形态 <select id="cloud-preset"></select></label>
 <label>覆盖 <input id="cloud-coverage" type="range" min=".04" max="1" step=".01"></label>
 <label>厚度 <input id="cloud-thickness" type="range" min=".025" max=".95" step=".005"></label>
 <label>观察角度 <input id="cloud-view" type="range" min="0" max="360" step="1" value="10"></label>
 <details><summary>成分能力（20 类）</summary><ul id="cloud-species"></ul></details>
 <output id="cloud-status"></output></section></main>`;
 const canvas=root.querySelector('canvas')!;
 const panel=root.querySelector<HTMLSelectElement>('#cloud-preset')!;
 const controls=['coverage','thickness','view'].map(id=>root.querySelector<HTMLInputElement>('#cloud-'+id)!);
 const status=root.querySelector<HTMLOutputElement>('#cloud-status')!;
 for(const p of cloudShapes.presets)panel.add(new Option(p.id+' · '+p.name_zh,p.id));
 const list=root.querySelector('#cloud-species')!;
 for(const species of speciesRegistry.species){
  const entry=document.createElement('li');
  entry.textContent=species.id+' '+species.name_zh+' · '+species.reference_capability;
  list.appendChild(entry);
 }
 const gl=canvas.getContext('webgl2',{antialias:false,alpha:false,preserveDrawingBuffer:true});
 if(!gl){status.textContent='WebGL2 不可用';return}
 const program=gl.createProgram();
 const build=(kind:number,source:string)=>{
  const shader=gl.createShader(kind)!;gl.shaderSource(shader,source);gl.compileShader(shader);
  if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(shader)??'cloud shader');
  gl.attachShader(program,shader);gl.deleteShader(shader);
 };
 build(gl.VERTEX_SHADER,`#version 300 es
 void main(){vec2 xy=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));
 gl_Position=vec4(xy*2.-1.,0,1);}`);
 build(gl.FRAGMENT_SHADER,fragment);gl.linkProgram(program);
 if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program)??'cloud link');
 gl.useProgram(program);
 const keys=['uResolution','uShape','uDetail','uCamera','uModel','uPreset'];
 const u=Object.fromEntries(keys.map(key=>[key,gl.getUniformLocation(program,key)]));
 function draw(){
  const width=Math.min(920,canvas.clientWidth),height=Math.min(625,canvas.clientHeight);
  canvas.width=width;canvas.height=height;
  const p=cloudShapes.presets[panel.selectedIndex]!,art=p.art;
  const id=Number(p.id.slice(1)),az=Number(controls[2]!.value)*Math.PI/180;
  const bird=id>=33&&id<=40?6.85:id>=17&&id<=24?4.2:2.55;
  gl!.viewport(0,0,width,height);
  gl!.uniform2f(u.uResolution!,width,height);
  gl!.uniform4f(u.uShape!,art.horizontal_to_vertical_aspect,Number(controls[0]!.value),
   art.base_fraction_of_valid_column*2.2,Number(controls[1]!.value));
  gl!.uniform4f(u.uDetail!,art.detail_noise_weight,art.domain_warp,art.edge_softness,art.seed_salt);
  gl!.uniform3f(u.uCamera!,Math.sin(az)*10,bird,Math.cos(az)*-10);
  gl!.uniform1i(u.uModel!,models.indexOf(p.density_model));gl!.uniform1i(u.uPreset!,id);
  gl!.drawArrays(gl!.TRIANGLES,0,3);
  status.textContent=p.id+' · '+p.name_zh+' · 科学门控 '+p.requires[0];
  canvas.dataset.preset=p.id;
 }
 function preset(){
  const p=cloudShapes.presets[panel.selectedIndex]!,a=p.art;
  controls[0]!.value=String((a.coverage_preference[0]!+a.coverage_preference[1]!)/2);
  controls[1]!.value=String(a.thickness_fraction_of_valid_column);
  draw();
 }
 const initial=new URLSearchParams(location.search).get('preset')??'M01';
 if(cloudShapes.presets.some(p=>p.id===initial))panel.value=initial;
 panel.onchange=preset;
 for(const control of controls)control.oninput=draw;
 addEventListener('resize',draw);
 preset();
}
