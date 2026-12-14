import {Constants} from '@babylonjs/core/Engines/constants';
import {ShaderMaterial} from '@babylonjs/core/Materials/shaderMaterial';
import {MultiRenderTarget} from '@babylonjs/core/Materials/Textures/multiRenderTarget';
import {Texture} from '@babylonjs/core/Materials/Textures/texture';
import type {RenderTargetTexture} from '@babylonjs/core/Materials/Textures/renderTargetTexture';
import type {FreeCamera} from '@babylonjs/core/Cameras/freeCamera';
import {Color4} from '@babylonjs/core/Maths/math.color';
import {Matrix,Vector3,Vector4} from '@babylonjs/core/Maths/math.vector';
import type {AbstractMesh} from '@babylonjs/core/Meshes/abstractMesh';
import {MeshBuilder} from '@babylonjs/core/Meshes/meshBuilder';
import type {Scene} from '@babylonjs/core/scene';

const shader={
  vertexSource:`attribute vec3 position;
    varying vec2 screen;
    void main(){screen=position.xy*2.;gl_Position=vec4(screen,0.,1.);}`,
  fragmentSource:`precision highp float;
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
    }`,
};

/** Local experimental cloud radiance and view-depth targets. */
export class CloudVolumeTarget {
  private readonly composite;
  private readonly material;
  private readonly targets:MultiRenderTarget[];
  private readonly clipCoefficients=Vector4.Zero();
  private readonly lastViewProjection=Matrix.Identity();
  private readonly lastPosition=Vector3.Zero();
  private readonly lastForward=Vector3.Zero();
  private camera:FreeCamera|null=null;
  private surface:RenderTargetTexture|null=null;
  private slot=0;
  private lastContext:string|null=null;
  private lastTime=0;
  private latest:MultiRenderTarget|null=null;
  private historyActive=false;

  constructor(scene:Scene,source:AbstractMesh,private readonly temporal=false){
    this.targets=Array.from({length:temporal?2:1},(_,i)=>{
      const target=new MultiRenderTarget('cloud-volume-target-'+i,{width:1,height:1},2,scene,{
        types:[Constants.TEXTURETYPE_HALF_FLOAT,Constants.TEXTURETYPE_FLOAT],
        samplingModes:[Texture.NEAREST_SAMPLINGMODE,Texture.NEAREST_SAMPLINGMODE],
        generateDepthBuffer:false,generateMipMaps:false,
      });
      target.renderList=[source];
      target.renderParticles=false;
      target.renderSprites=false;
      target.clearColor=new Color4(0,0,0,0);
      return target;
    });
    this.composite=MeshBuilder.CreatePlane('cloud-volume-composite',{size:1},scene);
    this.composite.isPickable=false;
    this.composite.alwaysSelectAsActiveMesh=true;
    this.composite.setEnabled(false);
    const engine=scene.getEngine();
    this.material=new ShaderMaterial('cloud-volume-composite',scene,shader,{
      attributes:['position'],
      samplers:['radiance','volumeDepth','surfaceDepth','previousRadiance','previousDepth'],
      uniforms:['clipCoefficients','topDownDepth','hasHistory','observer','rayRight','rayUp','rayForward',
        'previousViewProjection'],needAlphaBlending:true,
      defines:engine.isNDCHalfZRange?['HALF_Z_RANGE']:[],
    });
    this.material.disableDepthWrite=true;
    this.material.backFaceCulling=false;
    this.material.setInt('topDownDepth',Number(engine.isWebGPU));
    this.composite.material=this.material;
  }

  update(camera:FreeCamera,surface:RenderTargetTexture,width:number,height:number,context:string,time:number){
    const prior=this.latest;
    const target=this.targets[this.slot]!;
    this.slot=(this.slot+1)%this.targets.length;
    const sized=target.getSize(),resized=sized.width!==width||sized.height!==height;
    const changed=this.camera!==camera||this.surface!==surface;
    if(resized)for(const buffer of this.targets)buffer.resize({width,height});
    if(changed){
      this.hide();
      this.camera=camera;this.surface=surface;
    }
    if(changed||target!==prior){
      if(prior)camera.customRenderTargets=camera.customRenderTargets.filter(buffer=>buffer!==prior);
      if(!camera.customRenderTargets.includes(surface))camera.customRenderTargets.push(surface);
      camera.customRenderTargets.push(target);
    }
    this.material.setTexture('radiance',target.textures[0]!);
    this.material.setTexture('volumeDepth',target.textures[1]!);
    this.material.setTexture('surfaceDepth',surface);
    this.material.setTexture('previousRadiance',prior?.textures[0]??target.textures[0]!);
    this.material.setTexture('previousDepth',prior?.textures[1]??target.textures[1]!);
    const p=camera.getProjectionMatrix().m,forward=camera.getDirection(Vector3.Forward());
    this.material.setVector4('clipCoefficients',this.clipCoefficients.set(p[10]!,p[11]!,p[14]!,p[15]!));
    this.historyActive=this.temporal&&!!prior&&!changed&&!resized&&context===this.lastContext&&
      Math.abs(time-this.lastTime)<=90&&Vector3.DistanceSquared(camera.position,this.lastPosition)<800**2&&
      Vector3.Dot(forward,this.lastForward)>.965;
    this.material.setInt('hasHistory',Number(this.historyActive));
    if(this.temporal){
      this.material.setVector3('observer',camera.position);
      this.material.setVector3('rayRight',camera.getDirection(Vector3.Right()).scaleInPlace(1/p[0]!));
      this.material.setVector3('rayUp',camera.getDirection(Vector3.Up()).scaleInPlace(1/p[5]!));
      this.material.setVector3('rayForward',forward);
      this.material.setMatrix('previousViewProjection',this.lastViewProjection.clone());
      this.lastViewProjection.copyFrom(camera.getTransformationMatrix());
      this.lastPosition.copyFrom(camera.position);
      this.lastForward.copyFrom(forward);
    }
    this.lastContext=context;this.lastTime=time;this.latest=target;
    this.composite.layerMask=camera.layerMask;
    this.composite.setEnabled(true);
  }

  hide(){
    if(this.camera)this.camera.customRenderTargets=this.camera.customRenderTargets.filter(
      target=>!this.targets.includes(target as MultiRenderTarget)&&target!==this.surface,
    );
    this.camera=null;this.surface=null;this.latest=null;this.lastContext=null;
    this.historyActive=false;this.composite.setEnabled(false);
  }
  get size(){return this.composite.isEnabled()?this.latest?.getSize()??null:null}
  get history(){return this.historyActive}
  dispose(){this.hide();for(const target of this.targets)target.dispose();this.composite.dispose(false,true)}
}
