import { Color4, Vector3 } from '@babylonjs/core/Maths/math';
import { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Scene } from '@babylonjs/core/scene';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';

import type { EnvironmentPoint } from './api';
import { environmentField, weatherState } from './environment';

const PARTICLE_TEXTURE = (
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"8\" height=\"8\">' +
    '<circle cx=\"4\" cy=\"4\" r=\"3\" fill=\"white\"/></svg>',
  )
);

export class WeatherVisual {
  private readonly precipitation: ParticleSystem;
  private readonly clouds: Mesh[] = [];
  private windEastMps = 0;
  private windNorthMps = 0;
  private cloudFraction = 0;
  private weatherRate=0;
  private airHaze=0;
  private clearance=0;
  private archiveFog=0;
  private windDust=false;
  private quality=1.5;
  private cloudShiftX=0;
  private cloudShiftZ=0;
  private readonly cloudMaterial:StandardMaterial;

  constructor(private readonly scene: Scene, private readonly reference=false) {
    this.precipitation = new ParticleSystem('archived-precipitation', 1600, scene);
    this.precipitation.particleTexture = new Texture(
      PARTICLE_TEXTURE,
      scene,
      false,
      false,
    );
    this.precipitation.emitter = new Vector3(0, 20, 0);
    this.precipitation.minEmitBox = new Vector3(-12, 0, -12);
    this.precipitation.maxEmitBox = new Vector3(12, 5, 12);
    this.precipitation.blendMode=ParticleSystem.BLENDMODE_STANDARD;
    this.precipitation.minLifeTime = 0.5;
    this.precipitation.maxLifeTime = 2;
    this.precipitation.minSize = 0.03;
    this.precipitation.maxSize = 0.08;
    this.precipitation.gravity = new Vector3(0, -18, 0);
    this.precipitation.emitRate = 0;
    this.precipitation.start();
    const cloudMaterial = this.cloudMaterial = new StandardMaterial('cloud-layer-material', scene);
    cloudMaterial.diffuseColor = new Color3(0.85, 0.88, 0.92);
    const size=112,pixels=new Uint8Array(size*size*4);
    for(let y=0;y<size;y++)for(let x=0;x<size;x++){
      const u=(x+.5)/size*2-1,v=(y+.5)/size*2-1;
      const edge=1-Math.hypot(u*.87,v*1.04);
      const billows=.36*Math.cos(7*u+Math.sin(6*v))+.31*Math.cos(8*v-4*u)
       +.14*Math.sin(25*u+10*v)+.086*Math.cos(43*v-25*u);
      const noise=Math.max(.05,Math.min(1,.68+billows));
      const i=(y*size+x)*4;
      pixels[i]=166+noise*83;pixels[i+1]=177+noise*73;pixels[i+2]=189+noise*64;
      pixels[i+3]=Math.max(0,Math.min(1,edge*5))*noise*210;
    }
    const texture=RawTexture.CreateRGBATexture(pixels,size,size,scene,true,false);
    texture.hasAlpha=true;
    cloudMaterial.diffuseTexture=texture;
    cloudMaterial.useAlphaFromDiffuseTexture=true;
    cloudMaterial.specularColor.set(0,0,0);
    cloudMaterial.backFaceCulling = false;
    cloudMaterial.alpha = 0.64;
    for (let index = 0; index < 8; index += 1) {
      const cloud = MeshBuilder.CreateDisc(
        'parameterized-cloud-' + index,
        { radius: 92 + index % 3 * 24, tessellation: 20 },
        scene,
      );
      cloud.rotation.x = Math.PI / 2;
      cloud.material = cloudMaterial;
      cloud.isVisible = false;
      this.clouds.push(cloud);
    }
  }

  update(environment: EnvironmentPoint, playerPosition: Vector3): void {
    const east = environmentField(environment, 'eastward_wind').value;
    const north = environmentField(environment, 'northward_wind').value;
    this.windEastMps = east ?? 0;
    this.windNorthMps = north ?? 0;
    const precipitation = environmentField(environment, 'precipitation_rate').value;
    const cloud = environmentField(environment, 'cloud_fraction').value ?? 0;
    this.cloudFraction = Math.max(0, Math.min(1, cloud));
    const weather = weatherState(environment);
    this.precipitation.emitter = new Vector3(
      playerPosition.x,
      playerPosition.y + 20,
      playerPosition.z,
    );
    const fog=weather.events.includes('FOG');
    const extinction=weather.quality==='UNAVAILABLE'?0:(fog ? .011 : 0)+
      Math.min(.006,(precipitation??0)*3)+Math.max(0,cloud-.45)*.00022;
    const pressure=environmentField(environment,'surface_pressure').value??0;
    if(pressure<=0)this.cloudFraction=0;
    this.airHaze=this.reference||pressure<=0?0:Math.min(.00018,.000033*Math.sqrt(pressure/101325));
    this.archiveFog=extinction;
    this.applyFog();
    this.windDust=!this.reference&&pressure>2000&&Math.hypot(this.windEastMps,this.windNorthMps)>14&&
      (environmentField(environment,'liquid_water').value??0)<.05&&weather.quality!=='UNAVAILABLE';
    if (precipitation === null || precipitation <= 0 || weather.quality === 'UNAVAILABLE') {
      this.weatherRate=this.windDust?115:0;
      if(this.windDust){
        this.precipitation.color1=this.precipitation.color2=new Color4(.60,.49,.34,.34);
        this.precipitation.minScaleY=.65;this.precipitation.maxScaleY=1.2;
        this.precipitation.minSize=.045;this.precipitation.maxSize=.1;
        this.precipitation.minLifeTime=.65;this.precipitation.maxLifeTime=2.1;
        this.precipitation.gravity.set(this.windEastMps*.32,-1.3,this.windNorthMps*.32);
      }
      this.setQuality(this.quality);
      return;
    }
    // Visual particle count is an exposure mapping only. The archived SI rate,
    // phase, and region remain authoritative.
    this.weatherRate = Math.min(
      1400,
      Math.max(20, precipitation * 1.5e6 * (0.4 + cloud)),
    );
    this.setQuality(this.quality);
    const snow = weather.phase === 'SNOW';
    this.precipitation.minScaleY=snow ? .8 : 3;this.precipitation.maxScaleY=snow ? 1.3 : 7;
    this.precipitation.color1 = snow
      ? new Color4(0.9, 0.95, 1, 0.9)
      : new Color4(0.55, 0.72, 1, 0.75);
    this.precipitation.color2 = this.precipitation.color1;
    this.precipitation.minSize = snow ? 0.06 : 0.025;
    this.precipitation.maxSize = snow ? 0.16 : 0.055;
    this.precipitation.minLifeTime = snow ? 2 : 0.5;
    this.precipitation.maxLifeTime = snow ? 5 : 1.5;
    this.precipitation.gravity = new Vector3(
      this.windEastMps * 0.25,
      snow ? -2.5 : -22,
      this.windNorthMps * 0.25,
    );
  }

  setQuality(quality:number){
    this.quality=quality;this.applyFog();
    this.precipitation.emitRate=this.weatherRate*(quality===2 ? .33 : quality<=1 ? 1 : .65);
  }

  setClearance(clearance:number){
    if(clearance===this.clearance)return;
    this.clearance=clearance;
    this.applyFog();
  }
  private applyFog(){
    // Archived weather is a surface column. Keep its haze close to the ground
    // instead of filling the entire regional view with surface extinction.
    const density=this.archiveFog*Math.exp(-this.clearance/65)+this.heightHaze*(this.quality===2?.64:1);
    this.scene.fogMode=density>0?Scene.FOGMODE_EXP2:Scene.FOGMODE_NONE;
    this.scene.fogDensity=density;
  }
  get heightHaze(){return this.airHaze*Math.exp(-this.clearance/3200)}

  tick(dt:number,playerPosition:Vector3,sky:readonly number[],groundY=playerPosition.y){
    const emitter=this.precipitation.emitter as Vector3;
    emitter.set(playerPosition.x,playerPosition.y+(this.windDust?1.3:6),playerPosition.z);
    this.cloudShiftX+=this.windEastMps*dt*.12;
    this.cloudShiftZ+=this.windNorthMps*dt*.12;
    this.cloudMaterial.alpha=.64*Math.exp(-Math.max(0,this.clearance-250)/1100);
    this.cloudMaterial.emissiveColor.set((sky[0]??0)*.28,(sky[1]??0)*.28,(sky[2]??0)*.28);
    for(const [index,cloud] of this.clouds.entries()){
      const capacity=this.quality===2?3:this.quality<=1?8:6;
      cloud.isVisible=this.clearance<6000&&index<capacity&&index/capacity<this.cloudFraction;
      if(!cloud.isVisible)continue;
      const angle=index*2*Math.PI/8;
      const wrap=(value:number)=>((value+320)%640+640)%640-320;
      cloud.scaling.set(1.08+(index%3)*.38,.81+(index%2)*.35,1);
      cloud.position.set(
        playerPosition.x+wrap(256*Math.sin(angle)+this.cloudShiftX),
        groundY+57+(index%3)*17,
        playerPosition.z+wrap(222*Math.cos(angle)+this.cloudShiftZ),
      );
    }
  }

  dispose(): void {
    this.precipitation.dispose();
    for (const cloud of this.clouds) cloud.dispose(false, true);
  }
}
