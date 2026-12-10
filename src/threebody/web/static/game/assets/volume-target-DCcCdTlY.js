import{o as e,s as t,t as n}from"./math.vector.pure-DHuOuFju.js";import{n as r}from"./math.color.pure-znJOL_dH.js";import{n as i}from"./texture.pure-DqgVrsgZ.js";import{T as a,w as o}from"./game-CHfT0Rqn.js";import{t as s}from"./multiRenderTarget.pure-DMUChR8H.js";import{v as c}from"./math.vector-6ofjTtcP.js";var l={vertexSource:`attribute vec3 position;
    varying vec2 screen;
    void main(){screen=position.xy*2.;gl_Position=vec4(screen,0.,1.);}`,fragmentSource:`precision highp float;
    uniform highp sampler2D radiance,volumeDepth,surfaceDepth;
    uniform highp sampler2D previousRadiance,previousDepth;
    uniform vec4 clipCoefficients;
    uniform bool hasHistory;
    uniform vec3 observer,rayRight,rayUp,rayForward;
    uniform mat4 previousViewProjection;
    uniform bool topDownDepth;
    varying vec2 screen;
    void main(){
      vec2 uv=screen*.5+.5;
      if(topDownDepth)uv.y=1.-uv.y;
      float surface=textureLod(surfaceDepth,uv,0.).r;
      ivec2 size=textureSize(radiance,0);
      vec2 samplePosition=uv*vec2(size)-.5;
      ivec2 base=ivec2(floor(samplePosition));
      vec2 phase=fract(samplePosition);
      vec4 rgba=vec4(0.);
      float weightSum=0.,nearest=1.e18;
      for(int y=0;y<2;y++)for(int x=0;x<2;x++){
        ivec2 pos=clamp(base+ivec2(x,y),ivec2(0),size-1);
        vec2 distances=texelFetch(volumeDepth,pos,0).rg;
        vec4 color=texelFetch(radiance,pos,0);
        float weight=(x==0?1.-phase.x:phase.x)*(y==0?1.-phase.y:phase.y);
        if(surface>0. && distances.x>=surface)continue;
        // At a terrain discontinuity prefer samples with matching visibility.
        if(distances.y>0. && surface>0.){
          float separation=abs(distances.y-surface);
          weight*=1.-smoothstep(max(2.,surface*.004),max(18.,surface*.03),separation);
        }else if(distances.y>0. || surface>0.)weight*=.15;
        if(weight<.001)continue;
        weightSum+=weight;
        rgba+=color*weight;
        if(color.a>.001)nearest=min(nearest,distances.x);
      }
      if(weightSum<.001 || rgba.a/weightSum<.008 || nearest>1.e16)discard;
      rgba/=weightSum;
      if(hasHistory){
        vec3 ray=rayForward+screen.x*rayRight+screen.y*rayUp;
        vec4 old=previousViewProjection*vec4(observer+ray*nearest,1.);
        if(old.w>0.){
          vec2 uvPrevious=old.xy/old.w*.5+.5;
          if(topDownDepth)uvPrevious.y=1.-uvPrevious.y;
          if(all(greaterThan(uvPrevious,vec2(0.)))&&all(lessThan(uvPrevious,vec2(1.)))){
            vec2 priorDepth=textureLod(previousDepth,uvPrevious,0.).rg;
            vec4 prior=textureLod(previousRadiance,uvPrevious,0.);
            // Reject moved occluders, disoccluded samples and stale cloud coverage.
            float threshold=max(20.,old.w*.012);
            if(abs(priorDepth.x-old.w)<threshold && abs(prior.a-rgba.a)<.18 &&
              (priorDepth.y<=0.||priorDepth.x<priorDepth.y)){
              rgba=mix(rgba,prior,.27);
            }
          }
        }
      }
      float w=clipCoefficients.y*nearest+clipCoefficients.w;
      if(w<=0.)discard;
      float depth=(clipCoefficients.x*nearest+clipCoefficients.z)/w;
      #ifdef HALF_Z_RANGE
        gl_FragDepth=clamp(depth,0.,1.);
      #else
        gl_FragDepth=clamp(.5*(depth+1.),0.,1.);
      #endif
      gl_FragColor=vec4(rgba.rgb/rgba.a,min(1.,rgba.a));
    }`},u=class{temporal;composite;material;targets;clipCoefficients=t.Zero();lastViewProjection=n.Identity();lastPosition=e.Zero();lastForward=e.Zero();camera=null;surface=null;slot=0;lastContext=null;lastTime=0;latest=null;historyActive=!1;constructor(e,t,n=!1){this.temporal=n,this.targets=Array.from({length:n?2:1},(n,o)=>{let c=new s(`cloud-volume-target-`+o,{width:1,height:1},2,e,{types:[a.TEXTURETYPE_HALF_FLOAT,a.TEXTURETYPE_FLOAT],samplingModes:[i.NEAREST_SAMPLINGMODE,i.NEAREST_SAMPLINGMODE],generateDepthBuffer:!1,generateMipMaps:!1});return c.renderList=[t],c.renderParticles=!1,c.renderSprites=!1,c.clearColor=new r(0,0,0,0),c}),this.composite=o.CreatePlane(`cloud-volume-composite`,{size:1},e),this.composite.isPickable=!1,this.composite.alwaysSelectAsActiveMesh=!0,this.composite.setEnabled(!1);let u=e.getEngine();this.material=new c(`cloud-volume-composite`,e,l,{attributes:[`position`],samplers:[`radiance`,`volumeDepth`,`surfaceDepth`,`previousRadiance`,`previousDepth`],uniforms:[`clipCoefficients`,`topDownDepth`,`hasHistory`,`observer`,`rayRight`,`rayUp`,`rayForward`,`previousViewProjection`],needAlphaBlending:!0,defines:u.isNDCHalfZRange?[`HALF_Z_RANGE`]:[]}),this.material.disableDepthWrite=!0,this.material.backFaceCulling=!1,this.material.setInt(`topDownDepth`,Number(u.isWebGPU)),this.composite.material=this.material}update(t,n,r,i,a,o){let s=this.latest,c=this.targets[this.slot];this.slot=(this.slot+1)%this.targets.length;let l=c.getSize(),u=l.width!==r||l.height!==i,d=this.camera!==t||this.surface!==n;if(u)for(let e of this.targets)e.resize({width:r,height:i});d&&(this.hide(),this.camera=t,this.surface=n),(d||c!==s)&&(s&&(t.customRenderTargets=t.customRenderTargets.filter(e=>e!==s)),t.customRenderTargets.includes(n)||t.customRenderTargets.push(n),t.customRenderTargets.push(c)),this.material.setTexture(`radiance`,c.textures[0]),this.material.setTexture(`volumeDepth`,c.textures[1]),this.material.setTexture(`surfaceDepth`,n),this.material.setTexture(`previousRadiance`,s?.textures[0]??c.textures[0]),this.material.setTexture(`previousDepth`,s?.textures[1]??c.textures[1]);let f=t.getProjectionMatrix().m,p=t.getDirection(e.Forward());this.material.setVector4(`clipCoefficients`,this.clipCoefficients.set(f[10],f[11],f[14],f[15])),this.historyActive=this.temporal&&!!s&&!d&&!u&&a===this.lastContext&&Math.abs(o-this.lastTime)<=90&&e.DistanceSquared(t.position,this.lastPosition)<800**2&&e.Dot(p,this.lastForward)>.965,this.material.setInt(`hasHistory`,Number(this.historyActive)),this.temporal&&(this.material.setVector3(`observer`,t.position),this.material.setVector3(`rayRight`,t.getDirection(e.Right()).scaleInPlace(1/f[0])),this.material.setVector3(`rayUp`,t.getDirection(e.Up()).scaleInPlace(1/f[5])),this.material.setVector3(`rayForward`,p),this.material.setMatrix(`previousViewProjection`,this.lastViewProjection.clone()),this.lastViewProjection.copyFrom(t.getTransformationMatrix()),this.lastPosition.copyFrom(t.position),this.lastForward.copyFrom(p)),this.lastContext=a,this.lastTime=o,this.latest=c,this.composite.layerMask=t.layerMask,this.composite.setEnabled(!0)}hide(){this.camera&&(this.camera.customRenderTargets=this.camera.customRenderTargets.filter(e=>!this.targets.includes(e)&&e!==this.surface)),this.camera=null,this.surface=null,this.latest=null,this.lastContext=null,this.historyActive=!1,this.composite.setEnabled(!1)}get size(){return this.composite.isEnabled()?this.latest?.getSize()??null:null}get history(){return this.historyActive}dispose(){this.hide();for(let e of this.targets)e.dispose();this.composite.dispose(!1,!0)}};export{u as CloudVolumeTarget};