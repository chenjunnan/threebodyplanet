import { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';

/** High tier keeps one small shadow map near the player. Other lights retain the contact proxies. */
export class CloseLighting {
  private map:ShadowGenerator|null=null;
  private light:DirectionalLight|null=null;
  private next=0;
  private readonly anchor=new Vector3();
  update(quality:number,lights:readonly DirectionalLight[],feet:Vector3,casters:()=>AbstractMesh[]){
    if(quality!==1){this.dispose();return}
    const now=performance.now();
    if(now<this.next)return;
    this.next=now+420;
    const dominant=lights.reduce((best,light)=>light.intensity>best.intensity?light:best,lights[0]!);
    if(dominant.intensity<.025){this.dispose();return}
    if(!this.light||this.light.intensity<dominant.intensity*.73){
      this.dispose();this.light=dominant;
      this.map=new ShadowGenerator(768,dominant);
      this.map.usePercentageCloserFiltering=true;
      this.map.bias=.0012;this.map.normalBias=.04;
      dominant.autoUpdateExtends=false;dominant.shadowOrthoScale=0;dominant.shadowFrustumSize=37;
      dominant.shadowMinZ=.1;dominant.shadowMaxZ=85;
    }
    this.anchor.copyFrom(lights.find(l=>l===this.light)!.direction).scaleInPlace(-29).addInPlace(feet);
    this.light.position.copyFrom(this.anchor);
    const shadow=this.map?.getShadowMap();
    if(shadow)shadow.renderList=casters().filter(mesh=>mesh.isEnabled()&&!mesh.isDisposed()).slice(0,16);
  }
  dispose(){
    if(!this.map)return;
    this.map.dispose();this.map=null;
    if(this.light)this.light.position.setAll(0);
    this.light=null;
  }
}
