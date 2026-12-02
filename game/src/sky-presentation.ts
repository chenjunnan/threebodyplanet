import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import type { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import type { Scene } from '@babylonjs/core/scene';
import type { Vec3 } from './physics';

const vertexSource=`
  precision highp float;
  attribute vec3 position;
  varying vec2 screen;
  void main(){ screen=position.xy*2.0; gl_Position=vec4(screen,0.999999,1.0); }
`;
const fragmentSource=`
  precision highp float;
  varying vec2 screen;
  uniform vec3 sky;
  uniform vec3 halo0;
  uniform vec3 halo1;
  uniform vec3 halo2;
  float bloom(vec3 h){
    vec2 d=(screen-h.xy)*vec2(1.5,1.0);
    float radius=dot(d,d);
    return (exp(-radius*64.0)*.73+exp(-radius*14.0)*.27)*h.z;
  }
  void main(){
    float horizon=(1.0-smoothstep(0.04,0.84,abs(screen.y)))*0.16;
    float halo=min(0.29,bloom(halo0)+bloom(halo1)+bloom(halo2))*(1.0-smoothstep(.73,.87,abs(screen.y)));
    gl_FragColor=vec4(clamp(sky*(1.0+horizon+halo),0.0,1.0),1.0);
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
      attributes:['position'],uniforms:['sky','halo0','halo1','halo2'],
    });
    this.material.backFaceCulling=false;this.material.disableDepthWrite=true;
    this.mesh.material=this.material;
    this.mesh.setEnabled(!this.reference);
  }

  setQuality(quality:number){this.quality=quality;this.mesh.setEnabled(quality!==2&&!this.reference)}

  update(sky:Vec3,eye:Vector3,lights:readonly DirectionalLight[]){
    if(this.quality===2||this.reference)return;
    this.material.setColor3('sky',new Color3(...sky));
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
