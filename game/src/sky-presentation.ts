import { Constants } from '@babylonjs/core/Engines/constants';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector2, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import type { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import type { Scene } from '@babylonjs/core/scene';
import type { Vec3 } from './physics';

const vertexSource=`
  precision highp float;
  attribute vec3 position;
  varying vec2 screen;
  void main(){ screen=position.xy*2.0; gl_Position=vec4(screen,1.0,1.0); }
`;
const fragmentSource=`
  precision highp float;
  varying vec2 screen;
  uniform vec3 sky;
  uniform vec2 viewVertical;
  uniform vec3 halo0;
  uniform vec3 halo1;
  uniform vec3 halo2;
  float bloom(vec3 h){
    vec2 d=(screen-h.xy)*vec2(1.5,1.0);
    float radius=dot(d,d);
    float core=max(0.0,1.0-radius*41.0);
    float haze=max(0.0,1.0-radius*6.7);
    return (core*core*.67+haze*haze*haze*.33)*h.z;
  }
  void main(){
    float elevation=viewVertical.x+screen.y*viewVertical.y;
    float horizon=(1.0-smoothstep(0.012,0.43,abs(elevation)))*0.37;
    float zenith=smoothstep(.02,.75,elevation)*.55;
    float halo=min(0.29,bloom(halo0)+bloom(halo1)+bloom(halo2))*(1.0-smoothstep(.73,.87,abs(screen.y)));
    vec3 base=sky*(1.0-zenith);
    vec3 airlight=mix(sky,vec3(max(max(sky.r,sky.g),sky.b)),.37)*(1.0-base)*(horizon+halo);
    gl_FragColor=vec4(clamp(base+airlight,0.0,1.0),1.0);
  }
`;

export class SkyPresentation {
  private readonly material;
  private readonly mesh;
  private quality=1.5;
  constructor(private readonly scene:Scene, private readonly reference=false){
    this.mesh=MeshBuilder.CreatePlane('sky-visual-gradient',{size:1},scene);
    this.mesh.alwaysSelectAsActiveMesh=true;this.mesh.isPickable=false;
    this.material=new ShaderMaterial('sky-visual-gradient',scene,{vertexSource,fragmentSource},{
      attributes:['position'],uniforms:['sky','viewVertical','halo0','halo1','halo2'],
    });
    this.material.backFaceCulling=false;this.material.disableDepthWrite=true;
    this.material.depthFunction=Constants.ALWAYS;
    this.mesh.metadata={skyBackground:true};
    this.mesh.layerMask=0x0fffffff;
    this.mesh.material=this.material;
    this.mesh.setEnabled(!this.reference);
  }

  setQuality(quality:number){this.quality=quality;this.mesh.setEnabled(quality!==2&&!this.reference)}

  update(sky:Vec3,eye:Vector3,lights:readonly DirectionalLight[],spectral=false){
    this.mesh.setEnabled(!spectral&&this.quality!==2&&!this.reference);
    if(this.quality===2||this.reference)return;
    this.material.setColor3('sky',new Color3(...sky));
    const camera=this.scene.activeCamera;
    const forward=camera?.getDirection(Vector3.Forward()).y??0;
    const up=camera?.getDirection(Vector3.Up()).y??1;
    this.material.setVector2('viewVertical',new Vector2(forward,up*Math.tan((camera?.fov??1.05)*.5)));
    const matrix=this.scene.getTransformMatrix();
    for(const [i,light] of lights.entries()){
      const p=Vector3.TransformCoordinates(eye.subtract(light.direction.scale(40000)),matrix);
      const w=matrix.m[3]!*eye.x+matrix.m[7]!*eye.y+matrix.m[11]!*eye.z+matrix.m[15]!;
      const facing=w-40000*(matrix.m[3]!*light.direction.x+matrix.m[7]!*light.direction.y+
        matrix.m[11]!*light.direction.z);
      const strength=facing>0?Math.min(.19,light.intensity*.11):0;
      // Halos are a camera-space proxy. The P1.2 star disk shader stays authoritative.
      this.material.setVector3('halo'+i,new Vector3(p.x,p.y, strength));
    }
  }
}
