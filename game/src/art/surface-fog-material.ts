import {MaterialPluginBase} from '@babylonjs/core/Materials/materialPluginBase';
import type {Material} from '@babylonjs/core/Materials/material';
import type {UniformBuffer} from '@babylonjs/core/Materials/uniformBuffer';

import {NO_SURFACE_FOG,type SurfaceFogState} from '../surface-fog';

export class SurfaceFogMaterial extends MaterialPluginBase{
  state:SurfaceFogState=NO_SURFACE_FOG;
  groundY=0;
  constructor(material:Material,private readonly pbr:boolean){
    super(material,'LocalSurfaceMist',245,{},true,true);
  }
  getUniforms(){return {ubo:[{name:'groundMist',size:4,type:'vec4'}],fragment:'uniform vec4 groundMist;'}}
  bindForSubMesh(buffer:UniformBuffer){
    buffer.updateFloat4('groundMist',this.state.rangeM,this.state.heightM,this.state.opacity,this.groundY);
  }
  getCustomCode(type:string){
    if(type!=='fragment')return null;
    const color=this.pbr?'finalDiffuse':'color.rgb';
    return {
      CUSTOM_FRAGMENT_DEFINITIONS:`
        float groundMistIntegral(float y){
          float h=clamp(y,0.,1.);
          return min(0.,y)+h-.5*h*h;
        }`,
      [this.pbr?'CUSTOM_FRAGMENT_BEFORE_FINALCOLORCOMPOSITION':'CUSTOM_FRAGMENT_BEFORE_FOG']:`
        #ifdef FOG
        if(groundMist.z>.0001){
          vec3 mistRay=vPositionW-vEyePosition.xyz;
          float path=length(mistRay);
          float fraction=min(1.,groundMist.x/max(.01,path));
          float a=(vEyePosition.y-groundMist.w)/groundMist.y;
          float b=a+mistRay.y*fraction/groundMist.y;
          float span=b-a;
          float layer=abs(span)<.001?1.-clamp(a,0.,1.):
            clamp((groundMistIntegral(b)-groundMistIntegral(a))/span,0.,1.);
          float opacity=groundMist.z*(1.-exp(-2.3*layer*min(path,groundMist.x)/groundMist.x));
          vec3 mist=mix(vec3(dot(vFogColor,vec3(.2126,.7152,.0722))),vFogColor,.24);
          ${color}=mix(${color},mist,opacity);
        }
        #endif`,
    };
  }
}
