import { Color4, Vector3 } from '@babylonjs/core/Maths/math';
import { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
import { Scene } from '@babylonjs/core/scene';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';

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
  private windEastMps = 0;
  private windNorthMps = 0;
  private weatherRate=0;
  private airHaze=0;
  private clearance=0;
  private archiveFog=0;
  private quality=1.5;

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
  }

  update(environment: EnvironmentPoint, playerPosition: Vector3): void {
    const east = environmentField(environment, 'eastward_wind').value;
    const north = environmentField(environment, 'northward_wind').value;
    this.windEastMps = east ?? 0;
    this.windNorthMps = north ?? 0;
    const precipitation = environmentField(environment, 'precipitation_rate').value;
    const cloud = environmentField(environment, 'cloud_fraction').value ?? 0;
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
    this.airHaze=this.reference||pressure<=0?0:Math.min(.00018,.000033*Math.sqrt(pressure/101325));
    this.archiveFog=extinction;
    this.applyFog();
    if (pressure <= 0 || precipitation === null || precipitation <= 0
        || weather.quality === 'UNAVAILABLE') {
      this.weatherRate=0;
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

  tick(playerPosition:Vector3){
    const emitter=this.precipitation.emitter as Vector3;
    emitter.set(playerPosition.x,playerPosition.y+6,playerPosition.z);
  }

  dispose(): void {
    this.precipitation.dispose();
  }
}
