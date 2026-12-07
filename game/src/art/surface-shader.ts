// All coordinates are in metres, evaluated in the same planet-fixed frame as the tiles.
export const surfaceDefinitions=`
uniform sampler2D p231Color;
uniform sampler2D p231Normal;
uniform sampler2D p231ORM;
vec3 p235SurfaceOrm = vec3(1.0, .86, 0.0);

vec3 p235WorldToPlanet(vec3 v) {
  return v.x*p231East.xyz + v.y*p231Up.xyz + v.z*p231North.xyz;
}
float p235Hash(vec2 cell){
  vec3 p=fract(vec3(cell.xyx)*vec3(.1031,.11369,.13787));
  p+=dot(p,p.yzx+19.19+p231Style.w);
  return fract((p.x+p.y)*p.z);
}
float p235Noise(vec2 uv,float period){
  vec2 i=floor(uv),t=fract(uv);
  t=t*t*(3.0-2.0*t);
  float a=p235Hash(mod(i,period)),b=p235Hash(mod(i+vec2(1,0),period));
  float c=p235Hash(mod(i+vec2(0,1),period)),d=p235Hash(mod(i+vec2(1,1),period));
  return mix(mix(a,b,t.x),mix(c,d,t.x),t.y);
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

// Select compatible materials with a continuous mask, independent of tile and render origin.
const surfaceLayers=`
  vec3 local=p231Origin.xyz+p235WorldToPlanet(vPositionW);
  vec3 planetNormal=p235WorldToPlanet(normalW);
  int flatAxis=p235DominantAxis(p231Up.xyz);
  vec2 plane=p235Projection(local,flatAxis);
  vec3 eye=vEyePosition.xyz-vPositionW;
  float reach=dot(eye,eye);
  float broad=p235Noise(plane/512.0,128.0);
  float patches=p235Noise(plane/64.0+vec2(broad*.73,-broad*.62),1024.0);
  float weathered=p235Noise(plane/16.0+vec2(patches,-broad)*.9,4096.0);
  float slope=1.0-abs(normalW.y);
  #ifdef P236_GEOLOGY
    slope+=p231View.x*(patches-.34)*.10;
  #endif
  // Mineral and sediment masks share a planet-fixed field at every mesh LOD.
  // Warp the contour before blending so the boundary varies over several scales.
  float ragged=(weathered-.5)*.065+(patches-.5)*.095;
  float rock=smoothstep(.025,.205,slope+ragged);
  float primary=p231Style.x;
  float secondary=5.0;
  float deposit=smoothstep(.33,.76,patches+(weathered-.5)*.18)*(1.0-rock);
  float blend=rock*.92;
  vec3 sedimentTint=mix(vec3(1.),vec3(1.09,1.04,.92),deposit*.78);
  if(p231Style.y>.12){
    primary=8.0;secondary=7.0;sedimentTint=vec3(1.);
    blend=smoothstep(.14,.87,patches*.55+weathered*.45+p231Style.y*.21);
  }
  if(p231Style.z>.04){secondary=9.0;blend=max(blend,p231Style.z);}
  if(p231View.y>=0.0){primary=p231View.y;secondary=primary;blend=0.0;sedimentTint=vec3(1.);}
  float farWeight=smoothstep(6000.0,55000.0,reach);
  float textureWeight=(1.0-.66*farWeight)*(1.0-smoothstep(220000.0,3100000.0,reach));
  vec3 warp=vec3(patches-.5,weathered-.5,broad-.5);
  vec3 nearPoint=local+warp*1.35;
  #ifdef P236_GEOLOGY
    // Distort the metre-scale scan repeats with a stable, independent local field.
    float twist=p235Noise(plane/4.0+vec2(3.7,9.1),16384.0)-.5;
    float shift=p235Noise(plane/8.0+vec2(7.1,-2.7),8192.0)-.5;
    nearPoint+=vec3(twist,shift,twist-shift)*2.30;
  #endif
  vec3 farPoint=(local+warp*28.0)*.0625;
  #ifdef P236_GEOLOGY
    float nearPixelSize=max(length(dFdx(nearPoint)),length(dFdy(nearPoint)));
    textureWeight*=1.0-.86*(1.0-farWeight)*smoothstep(.18,1.1,nearPixelSize);
  #endif
  vec3 tint=mix(p235TileColor(primary),p235TileColor(secondary),blend);
  float macro=1.0+(broad-.5)*.24+(patches-.5)*.19;
  #ifdef P236_GEOLOGY
    vec3 fixedPosition=p236Radial.xyz+p235WorldToPlanet(vPositionW);
    vec2 regionalPlane=vec2(dot(fixedPosition,vec3(.78,.45,.39)),dot(fixedPosition,vec3(-.31,.82,.48)));
    float region=p235Noise(regionalPlane/4900.0,512.0);
    float continent=p235Noise(regionalPlane/46000.0,256.0);
    // The radial coordinate follows the same planet-fixed frame across tile changes.
    float strataPhase=length(fixedPosition)*.053+broad*5.6+region*5.4;
    float bands=sin(strataPhase)+.35*sin(strataPhase*2.67+weathered);
    float separation=rock*max(0.0,1.0-fwidth(strataPhase)*.65);
    macro*=1.0+(region-.5)*.25+(continent-.5)*.26+bands*separation*.11;
  #endif
`;

const fastSurfaceFragment=`
  ${surfaceLayers}
  if(textureWeight>0.0){
    vec2 uv=p235Projection(nearPoint,flatAxis);
    vec2 primaryUV=p235AtlasCoord(uv/p235MetresPerRepeat(primary),primary);
    vec2 secondaryUV=p235AtlasCoord(uv/p235MetresPerRepeat(secondary),secondary);
    float mip=.50+2.45*smoothstep(20.0,68000.0,reach);
    vec3 color=vec3(0.0);
    if(farWeight<1.0){
      color=textureLod(p231Color,primaryUV,mip).rgb;
      if(blend>.002)color=mix(color,textureLod(p231Color,secondaryUV,mip).rgb,blend);
    }
    if(farWeight>0.0){
      vec2 distant=p235Projection(farPoint,flatAxis);
      vec3 farColor=textureLod(p231Color,p235AtlasCoord(distant/p235MetresPerRepeat(primary),primary),2.0).rgb;
      color=mix(color,farColor*tint/p235TileColor(primary),farWeight);
    }
    tint=mix(tint,color,textureWeight);
    #ifdef P235_NEAR_NORMAL
      float micro=1.0-smoothstep(64.0,576.0,reach);
      if(micro>0.0){
        vec3 sampleNormal=textureLod(p231Normal,primaryUV,mip).rgb;
        if(blend>.002)sampleNormal=mix(sampleNormal,textureLod(p231Normal,secondaryUV,mip).rgb,blend);
        vec3 offset=p235NormalOffset(sampleNormal,flatAxis,planetNormal);
        normalW=normalize(normalW+micro*.72*p235PlanetToWorld(offset));
      }
    #endif
  }
  baseColor.rgb*=tint*sedimentTint*macro*1.46;
`;

export function surfaceFragment(pbr:boolean){
  if(!pbr)return fastSurfaceFragment;
  return `
    ${surfaceLayers}
    vec3 dx=dFdx(nearPoint),dy=dFdy(nearPoint);
    vec3 farDx=dFdx(farPoint),farDy=dFdy(farPoint);
    vec3 texel=tint;
    if(textureWeight>0.0){
      #ifdef P231_HIGH
        vec3 w=planetNormal*planetNormal;
        w=w*w;w/=max(1e-5,w.x+w.y+w.z);
        float micro=1.0-smoothstep(256.0,4900.0,reach);
        vec3 bump=vec3(0.0),orm=vec3(0.0);
        texel=vec3(0.0);
        for(int axis=0;axis<3;axis++){
          vec3 color=vec3(0.0);
          if(farWeight<1.0){
            color=p235TileOnAxis(p231Color,nearPoint,dx,dy,primary,axis);
            if(blend>.002)color=mix(color,p235TileOnAxis(p231Color,nearPoint,dx,dy,secondary,axis),blend);
          }
          if(farWeight>0.0){
            vec3 farColor=p235TileOnAxis(p231Color,farPoint,farDx,farDy,primary,axis);
            if(blend>.002)farColor=mix(farColor,p235TileOnAxis(p231Color,farPoint,farDx,farDy,secondary,axis),blend);
            color=mix(color,farColor,farWeight);
          }
          texel+=w[axis]*color;
          if(micro>0.0){
            vec3 normalTexel=p235TileOnAxis(p231Normal,nearPoint,dx,dy,primary,axis);
            vec3 materialTexel=p235TileOnAxis(p231ORM,nearPoint,dx,dy,primary,axis);
            if(blend>.002){
              normalTexel=mix(normalTexel,p235TileOnAxis(p231Normal,nearPoint,dx,dy,secondary,axis),blend);
              materialTexel=mix(materialTexel,p235TileOnAxis(p231ORM,nearPoint,dx,dy,secondary,axis),blend);
            }
            bump+=w[axis]*p235NormalOffset(normalTexel,axis,planetNormal);
            orm+=w[axis]*materialTexel;
          }
        }
        if(micro>0.0){
          normalW=normalize(normalW+micro*.77*p235PlanetToWorld(bump));
          p235SurfaceOrm=mix(p235SurfaceOrm,orm,micro);
        }
      #else
        texel=p235TileOnAxis(p231Color,nearPoint,dx,dy,primary,flatAxis);
      #endif
    }
    surfaceAlbedo*=toLinearSpace(mix(tint,texel,textureWeight)*sedimentTint*macro)*1.57*mix(.72,1.0,p235SurfaceOrm.r);
  `;
}
