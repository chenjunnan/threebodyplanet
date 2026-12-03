// All coordinates are in metres, evaluated in the same planet-fixed frame as the tiles.
export const surfaceDefinitions=`
uniform sampler2D p231Color;
uniform sampler2D p231Normal;
uniform sampler2D p231ORM;
vec3 p235SurfaceOrm = vec3(1.0, .86, 0.0);

vec3 p235WorldToPlanet(vec3 v) {
  return v.x*p231East.xyz + v.y*p231Up.xyz + v.z*p231North.xyz;
}
float p235Wave(float value) {
  float wave=1.0-abs(fract(value)*2.0-1.0);
  return wave*wave*(3.0-2.0*wave);
}
float p235Height(vec3 point) {
  return p231View.x+point.y+p231View.w*dot(point.xz,point.xz);
}
vec3 p235PlanetToWorld(vec3 v) {
  return vec3(dot(v,p231East.xyz),dot(v,p231Up.xyz),dot(v,p231North.xyz));
}
vec2 p235Projection(vec3 p, int axis) {
  return axis==0?p.zy:axis==1?p.xz:p.xy;
}
int p235DominantAxis(vec3 n) {
  vec3 a=abs(n);
  return a.x>=max(a.y,a.z)?0:a.y>=a.z?1:2;
}
float p235MetresPerRepeat(float cell) {
  return cell==3.0||cell==4.0||cell==10.0 ? 2.0 :
    cell==0.0||cell==5.0 ? 8.0 : 4.0;
}
vec2 p235AtlasCoord(vec2 uv,float cell) {
  vec2 tile=vec2(mod(cell,4.0),floor(cell*.25));
  return (tile+vec2(.03125)+fract(uv)*.9375)*.25;
}
vec3 p235ReadTile(sampler2D atlas, vec2 uv, vec2 dx, vec2 dy, float cell) {
  // Keep the filter within the wrapped gutters; the resolved far colour comes from the macro layer.
  float footprint=max(length(dx),length(dy));
  float limit=.234375*min(1.0,.05/max(footprint,1e-5));
  return textureGrad(atlas,p235AtlasCoord(uv,cell),dx*limit,dy*limit).rgb;
}
vec3 p235TileOnAxis(sampler2D atlas, vec3 p, vec3 dx, vec3 dy, float cell, int axis) {
  float scale=1.0/p235MetresPerRepeat(cell);
  return p235ReadTile(atlas,p235Projection(p,axis)*scale,p235Projection(dx,axis)*scale,p235Projection(dy,axis)*scale,cell);
}
vec3 p235TileColor(float cell) {
  if(cell==1.0) return vec3(.34,.34,.34);
  if(cell==2.0) return vec3(.55,.31,.21);
  if(cell==3.0) return vec3(.62,.52,.40);
  if(cell==4.0) return vec3(.52,.46,.37);
  if(cell==5.0) return vec3(.53,.43,.33);
  if(cell==6.0) return vec3(.43,.40,.36);
  if(cell==7.0) return vec3(.68,.76,.81);
  if(cell==8.0) return vec3(.47,.54,.57);
  if(cell==9.0) return vec3(.36,.23,.19);
  if(cell==10.0) return vec3(.55,.46,.37);
  return vec3(.52,.46,.39);
}
vec3 p235NormalOffset(vec3 texel, int axis, vec3 n) {
  vec2 slope=texel.xy*2.0-1.0;
  // Match the UV axes (U,V) used by each sample and the +Y tangent space of the source normal.
  vec3 offset=axis==0?vec3(0.0,slope.y,slope.x):
    axis==1?vec3(slope.x,0.0,slope.y):vec3(slope.x,slope.y,0.0);
  return offset-dot(offset,n)*n;
}
`;

// A single dominant projection and a short normal fade keep the medium tier
// independent of the high tier's full triplanar PBR path.
const fastSurfaceFragment=`
  vec3 sight=vEyePosition.xyz-vPositionW;
  float reach=dot(sight,sight);
  vec3 p=p231Origin.xyz+p235WorldToPlanet(vPositionW);
  vec3 phase=p/65536.0;
  float warp=p235Wave(dot(phase,vec3(63.0,-57.0,23.0)));
  float broad=p235Wave(dot(phase,vec3(53.0,29.0,-43.0))+warp*.67);
  float drift=p235Wave(dot(phase,vec3(431.0,179.0,-497.0))+broad*.40);
  float coverage=p235Wave(dot(phase,vec3(-761.0,643.0,379.0))+.46*drift);
  float cliff=smoothstep(.016,.17,1.0-abs(normalW.y));
  float sand=smoothstep(.56,.83,coverage)*(1.0-cliff);
  float detail=1.0-smoothstep(2100.0,27200.0,reach);
  float fineCoverage=coverage*detail;
  float rockSlot=p231Style.x;
  float outcrop=cliff>.30?(coverage>.66?6.0:5.0):rockSlot;
  float slot=sand>.51?(broad>.64?10.0:3.0):outcrop;
  vec3 tint=mix(p235TileColor(rockSlot),p235TileColor(3.0),sand*.46*detail);
  tint=mix(tint,p235TileColor(5.0),cliff*.62);
  if(p231Style.y>.12){
    // Ice inclusions and exposed frost share the water inventory's categorical branch.
    slot=coverage<p231Style.y*.78?7.0:8.0;
    tint=mix(p235TileColor(8.0),p235TileColor(7.0),p231Style.y*.78);
  }
  if(p231Style.z>.04){slot=9.0;tint=p235TileColor(9.0);}
  if(detail>0.0){
    float transition=min(abs(sand-.51),min(abs(cliff-.30),abs(cliff-.81)));
    transition=min(transition,sand>.51?abs(broad-.64):abs(coverage-.66));
    if(p231Style.y>.12)transition=abs(coverage-p231Style.y*.78);
    float tileWeight=smoothstep(.008,.12,transition);
    detail*=tileWeight;
    int axis=p235DominantAxis(cliff>.81?p235WorldToPlanet(normalW):p231Up.xyz);
    vec2 uv=p235Projection(p+vec3(coverage,broad*.22,-coverage*.83),axis);
    if(slot==5.0)uv.y=p235Height(vPositionW)+coverage*.16;
    uv/=p235MetresPerRepeat(slot);
    float mip=.65+3.45*smoothstep(20.0,3800.0,reach);
    vec2 sampleUV=p235AtlasCoord(uv,slot);
    vec3 scan=textureLod(p231Color,sampleUV,mip).rgb;
    // Match the local tint on both sides of a material switch without a second medium fetch.
    vec3 contrast=clamp(scan/max(p235TileColor(slot),vec3(.21)),vec3(.54),vec3(1.55));
    tint*=mix(vec3(1.0),contrast,detail);
    #ifdef P235_NEAR_NORMAL
      float micro=1.0-smoothstep(64.0,576.0,reach);
      if(micro>0.0){
        vec3 n=p235WorldToPlanet(normalW);
        vec3 offset=p235NormalOffset(textureLod(p231Normal,sampleUV,mip).rgb,axis,n);
        normalW=normalize(normalW+micro*tileWeight*.80*p235PlanetToWorld(offset));
      }
    #endif
  }
  float bed=abs(fract(p235Height(vPositionW)*.13+drift*.46)-.5);
  baseColor.rgb*=tint*(1.38+.16*broad+.10*fineCoverage+.10*bed*cliff*detail);
`;

export function surfaceFragment(pbr:boolean){
  if(!pbr)return fastSurfaceFragment;
  return `
  vec3 groundP=p231Origin.xyz+p235WorldToPlanet(vPositionW);
  vec3 groundN=p235WorldToPlanet(normalW);
  vec3 phase=groundP*.0000958738;
  // Integer frequencies make the colour fields continuous across the 65536 m origin wrap.
  float macro=sin(phase.x*107.0+cos(phase.z*83.0))*cos(phase.y*59.0+phase.z*63.0);
  float patches=sin(phase.x*829.0+sin(phase.y*621.0))*cos(phase.z*697.0+phase.y*337.0);
  float folds=sin(phase.x*191.0+phase.z*263.0);
  vec3 p=groundP+vec3(patches,macro,folds)*vec3(1.51,.32,1.17);
  vec3 dx=dFdx(p),dy=dFdy(p);
  vec3 eye=vEyePosition.xyz-vPositionW;
  float reach=dot(eye,eye);
  float cliff=smoothstep(.014,.17,1.0-abs(normalW.y));
  float height=p235Height(vPositionW);
  float beds=sin(height*.67+folds*1.8+.22*sin(height*2.3));
  // These classifications are only artwork. Archive-controlled phases take priority.
  float weathered=smoothstep(-.42,.38,patches*.65+macro*.42);
  float upland=smoothstep(120.0,3200.0,height);
  float slot=p231Style.x;
  float groundSlot=slot;
  float outcrop=cliff*(.80+.20*weathered);
  float deposit=smoothstep(.18,.68,patches+.28*macro)*(1.0-cliff);
  if(deposit>.40)groundSlot=weathered>.74?10.0:3.0;
  float exposed=weathered>.66?6.0:5.0;
  if(p231Style.x==2.0&&weathered<.43)exposed=2.0;
  if(outcrop>.29)slot=exposed;
  else slot=groundSlot;
  vec3 tint=mix(p235TileColor(p231Style.x),p235TileColor(3.0),deposit*.78);
  tint=mix(tint,p235TileColor(exposed),outcrop);
  if(p231Style.y>.12){
    slot=weathered<clamp(p231Style.y+.2,.2,.95)?7.0:8.0;
    tint=mix(p235TileColor(8.0),p235TileColor(7.0),clamp(p231Style.y+.2,.2,.95));
  }
  if(p231Style.z>.04){
    slot=9.0;
    tint=mix(tint,p235TileColor(9.0),max(.38,p231Style.z));
  }
  if(p231View.y>=0.0){slot=p231View.y;tint=p235TileColor(slot);}
  float detail=1.0-smoothstep(420.0,38000.0,reach);
  vec3 texel=tint;
  if(detail>0.0){
    #ifdef P231_HIGH
      vec3 w=groundN*groundN;
      w=w*w; w/=max(1e-5,w.x+w.y+w.z);
      texel=vec3(0.0);
      float micro=1.0-smoothstep(256.0,4900.0,reach);
      vec3 bump=vec3(0.0);
      vec3 orm=vec3(0.0);
      for(int axis=0;axis<3;axis++){
        texel+=w[axis]*p235TileOnAxis(p231Color,p,dx,dy,slot,axis);
        if(micro>0.0){
          bump+=w[axis]*p235NormalOffset(p235TileOnAxis(p231Normal,p,dx,dy,slot,axis),axis,groundN);
          orm+=w[axis]*p235TileOnAxis(p231ORM,p,dx,dy,slot,axis);
        }
      }
      if(micro>0.0){
        normalW=normalize(normalW+micro*.77*p235PlanetToWorld(bump));
        p235SurfaceOrm=mix(p235SurfaceOrm,orm,micro);
      }
    #else
      // Keep one base fetch. The dominant planet axis covers flat patches; steep faces
      // use their own normal to avoid grazing-angle stretching.
      int axis=p235DominantAxis(cliff>.55?groundN:p231Up.xyz);
      texel=p235TileOnAxis(p231Color,p,dx,dy,slot,axis);
      #ifdef P235_NEAR_NORMAL
        float micro=1.0-smoothstep(72.0,1024.0,reach);
        if(micro>0.0){
          vec3 bump=p235NormalOffset(p235TileOnAxis(p231Normal,p,dx,dy,slot,axis),axis,groundN);
          normalW=normalize(normalW+micro*.79*p235PlanetToWorld(bump));
        }
      #endif
    #endif
  }
  float geology=1.0+macro*.15+patches*.08-upland*.04+beds*cliff*.09*detail;
  vec3 ground=mix(tint,texel,detail)*geology;
  surfaceAlbedo*=toLinearSpace(ground)*1.57*mix(.72,1.0,p235SurfaceOrm.r);
`;
}
