import { Constants } from '@babylonjs/core/Engines/constants';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Vector2, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import type { Scene } from '@babylonjs/core/scene';
import type { Vec3 } from './physics';
import type { SpectralSkyLut } from './api';

export const SKY_WHITE = 12;

export function mapSpectralRadiance(input: readonly number[]): Vec3 {
  const peak = Math.max(...input, 0);
  return input.map(value => {
    const linear = Math.max(0, value) / (SKY_WHITE+peak);
    return linear <= .0031308 ? 12.92*linear : 1.055*Math.pow(linear, 1/2.4)-.055;
  }) as Vec3;
}

const vertexSource = `
  precision highp float;
  attribute vec3 position;
  varying vec2 screen;
  void main(){screen=position.xy*2.0;gl_Position=vec4(screen,1.0,1.0);}
`;
const fragmentSource = `
  precision highp float;
  varying vec2 screen;
  uniform highp sampler2D radiance;
  uniform vec3 east,up,forward;
  uniform vec2 rayScale;
  uniform float whitePoint;
  uniform float linearOutput;
  vec3 srgb(vec3 value){
    vec3 low=value*12.92;
    vec3 high=1.055*pow(value,vec3(1./2.4))-.055;
    return mix(high,low,lessThanEqual(value,vec3(.0031308)));
  }
  void main(){
    vec3 ray=normalize(forward+east*screen.x*rayScale.x+up*screen.y*rayScale.y);
    float azimuth=atan(ray.x,ray.z)/6.283185307;
    float elevation=asin(clamp(ray.y,-1.,1.))/1.570796327;
    vec2 uv=vec2(azimuth,.5+.5*sign(elevation)*sqrt(abs(elevation)));
    vec3 linear=max(vec3(0.),textureLod(radiance,uv,0.).rgb);
    vec3 mapped=linear/(whitePoint+max(linear.r,max(linear.g,linear.b)));
    gl_FragColor=vec4(linearOutput>.5?linear/whitePoint:srgb(mapped),1.);
  }
`;

export class SpectralSkyView {
  private readonly mesh;
  private readonly material;
  private texture: RawTexture | null = null;
  private size: [number, number] | null = null;
  private current:Float32Array|null=null;
  private transition:{from:Float32Array;to:Float32Array;seconds:number;lastUpload:number}|null=null;

  constructor(private readonly scene: Scene) {
    this.mesh = MeshBuilder.CreatePlane('v4-sky-view', {size:1}, scene);
    this.material = new ShaderMaterial('v4-sky-radiance', scene, {vertexSource, fragmentSource}, {
      attributes:['position'], uniforms:['east','up','forward','rayScale','whitePoint','linearOutput'],
      samplers:['radiance'],
    });
    this.material.backFaceCulling=false;
    this.material.disableDepthWrite=true;
    this.material.depthFunction=Constants.ALWAYS;
    this.mesh.metadata={skyBackground:true};
    this.mesh.layerMask=0x0fffffff;
    this.mesh.material=this.material;
    this.mesh.isPickable=false;
    this.mesh.alwaysSelectAsActiveMesh=true;
    this.mesh.setEnabled(false);
    this.material.setFloat('whitePoint',SKY_WHITE);
  }

  setLut(lut: SpectralSkyLut, smooth=false) {
    const [width,height]=lut.size;
    const values=new Float32Array(width*height*4);
    for(let p=0;p<width*height;p++){
      for(let c=0;c<3;c++)values[p*4+c]=lut.linear_srgb[p*3+c]!;
      values[p*4+3]=1;
    }
    this.transition=null;
    if(this.texture && this.size?.[0]===width && this.size[1]===height){
      if(smooth&&this.current){
        this.transition={from:this.current.slice(),to:values,seconds:0,lastUpload:0};
        return;
      }
      this.texture.update(values);
    }else{
      this.texture?.dispose();
      this.texture=RawTexture.CreateRGBATexture(values,width,height,this.scene,false,false,
        Texture.BILINEAR_SAMPLINGMODE,Constants.TEXTURETYPE_FLOAT);
      this.texture.wrapU=Texture.WRAP_ADDRESSMODE;
      this.texture.wrapV=Texture.CLAMP_ADDRESSMODE;
      this.material.setTexture('radiance',this.texture);
      this.size=lut.size;
    }
    this.current=values;
  }

  update(show: boolean, linearOutput=false, dt=0) {
    this.mesh.setEnabled(show && !!this.texture);
    const camera=this.scene.activeCamera;
    if(!show || !camera)return;
    const blend=this.transition, current=this.current;
    if(blend&&current&&this.texture){
      blend.seconds+=dt;
      const alpha=Math.min(1,blend.seconds/.38);
      if(alpha===1||blend.seconds-blend.lastUpload>=.045){
        for(let i=0;i<current.length;i++)current[i]=blend.from[i]!+(blend.to[i]!-blend.from[i]!)*alpha;
        this.texture.update(current);blend.lastUpload=blend.seconds;
        if(alpha===1)this.transition=null;
      }
    }
    const engine=this.scene.getEngine();
    this.material.setFloat('linearOutput',Number(linearOutput));
    const v=Math.tan(camera.fov*.5);
    this.material.setVector2('rayScale',new Vector2(v*engine.getAspectRatio(camera),v));
    this.material.setVector3('east',camera.getDirection(Vector3.Right()));
    this.material.setVector3('up',camera.getDirection(Vector3.Up()));
    this.material.setVector3('forward',camera.getDirection(Vector3.Forward()));
  }

  get textureSize(){ return this.size }
  get reflectionTexture(){return this.texture}
}
