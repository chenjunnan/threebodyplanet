import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase';
import type { Material } from '@babylonjs/core/Materials/material';
import type { Texture } from '@babylonjs/core/Materials/Textures/texture';
import type { UniformBuffer } from '@babylonjs/core/Materials/uniformBuffer';
import type { LocalFrame, Vec3 } from '../physics';

export interface CloudShadowSource {
  radius:number;top:number;bounds:Texture;weather:Texture;
  directions:readonly Vec3[];weights:Vec3;
}
const uniforms=['p238CloudOrigin','p238CloudEast','p238CloudUp','p238CloudNorth',
  'p238CloudInfo','p238CloudWeight','p238Sun0','p238Sun1','p238Sun2'];

const definitions=`
#ifdef P238_CLOUD_SHADOW
uniform sampler2D p238CloudBounds,p238Weather;
vec2 p238CloudUV(vec3 p){
  vec3 n=normalize(p);
  return vec2(atan(n.y,n.x)/6.283185307+.5,n.z*.5+.5);
}
float p238SunShadow(vec3 p,vec3 direction,float weight){
  float sunHeight=dot(normalize(p),direction);
  if(weight<.001||sunHeight<=.03)return 0.;
  float b=dot(p,direction);
  float cap=p238CloudInfo.y;
  float estimated=max(0.,sqrt(max(0.,b*b+cap*cap-dot(p,p)))-b);
  vec4 field=texture2D(p238CloudBounds,p238CloudUV(p+direction*estimated*.7));
  if(field.z<.001)return 0.;
  float middle=1.+(field.x+field.y)/(2.*field.z);
  float lengthSq=dot(p,p);
  if(lengthSq>middle*middle)return 0.;
  float distance=sqrt(max(0.,b*b+middle*middle-lengthSq))-b;
  vec2 uv=p238CloudUV(p+direction*distance);
  field=texture2D(p238CloudBounds,uv);
  float weather=texture2D(p238Weather,uv).r*(255./128.);
  return weight*(1.-exp(-min(8.,field.w*weather*field.z/max(.22,sunHeight))));
}
float p238Shadow(vec3 worldPoint){
  vec3 p=(p238CloudOrigin.xyz+p238CloudEast.xyz*worldPoint.x
      +p238CloudUp.xyz*worldPoint.y+p238CloudNorth.xyz*worldPoint.z)/p238CloudInfo.x;
  return 1.-.64*(
      p238SunShadow(p,p238Sun0.xyz,p238CloudWeight.x)
     +p238SunShadow(p,p238Sun1.xyz,p238CloudWeight.y)
     +p238SunShadow(p,p238Sun2.xyz,p238CloudWeight.z));
}
#endif
`;

export class CloudGroundShadow extends MaterialPluginBase {
  private value:CloudShadowSource|null=null;
  frame:LocalFrame|null=null;
  constructor(material:Material,private readonly pbr:boolean){
    super(material,'CloudGroundShadow',230,{P238_CLOUD_SHADOW:false},true,true);
  }
  set source(value:CloudShadowSource|null){
    const changed=!!this.value!==!!value;
    this.value=value;
    if(changed)this.markAllDefinesAsDirty();
  }
  prepareDefines(defines:Record<string,unknown>){defines.P238_CLOUD_SHADOW=!!this.value;}
  getSamplers(samplers:string[]){samplers.push('p238CloudBounds','p238Weather')}
  getUniforms(){return {
    ubo:uniforms.map(name=>({name,size:4,type:'vec4'})),
    fragment:uniforms.map(name=>`uniform vec4 ${name};`).join('\n'),
  }}
  bindForSubMesh(u:UniformBuffer){
    const frame=this.frame,s=this.value;
    if(!s||!frame)return;
    u.updateFloat4('p238CloudOrigin',...frame.originEcef,0);
    u.updateFloat4('p238CloudEast',...frame.east,0);
    u.updateFloat4('p238CloudUp',...frame.up,0);
    u.updateFloat4('p238CloudNorth',...frame.north,0);
    u.updateFloat4('p238CloudInfo',s.radius,1+s.top/s.radius,0,0);
    u.updateFloat4('p238CloudWeight',...s.weights,0);
    for(let i=0;i<3;i++)u.updateFloat4('p238Sun'+i,...(s.directions[i]??[0,0,0]),0);
    u.setTexture('p238CloudBounds',s.bounds);u.setTexture('p238Weather',s.weather);
  }
  getCustomCode(type:string){
    if(type!=='fragment')return null;
    return {CUSTOM_FRAGMENT_DEFINITIONS:definitions,CUSTOM_FRAGMENT_BEFORE_FOG:`
#ifdef P238_CLOUD_SHADOW
    ${this.pbr?'finalColor':'color'}.rgb*=p238Shadow(vPositionW);
#endif
`};
  }
}
