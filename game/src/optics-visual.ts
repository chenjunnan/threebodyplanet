import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial';
import { Color3, Vector3 } from '@babylonjs/core/Maths/math';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import type { Scene } from '@babylonjs/core/scene';

import {SkyPresentation} from './sky-presentation';

import type { OpticalFrame, OpticalOrbitBracket, OpticalStar } from './api';
import { dot, normalize, planetSurfaceBasis, stellarAngularRadius, type Vec3 } from './physics';

const DISK_RANGE_M = 100_000;
const BLACK: Vec3 = [0, 0, 0];

const vertexSource = `
  precision highp float;
  attribute vec3 position;
  uniform mat4 world;
  uniform mat4 worldViewProjection;
  varying vec3 worldPosition;
  void main() {
    worldPosition = (world * vec4(position, 1.0)).xyz;
    gl_Position = worldViewProjection * vec4(position, 1.0);
  }
`;
const fragmentSource = `
  precision highp float;
  varying vec3 worldPosition;
  uniform vec3 eye;
  uniform vec3 starDirection;
  uniform vec3 displayColor;
  uniform vec3 skyColor;
  uniform float horizonSin;
  uniform float radiusCos;
  void main() {
    vec3 ray = normalize(worldPosition - eye);
    // Both edges are angular masks on a camera-facing quad.
    float separation=dot(ray,starDirection)-radiusCos;
    if (ray.y < horizonSin || separation < 0.0) discard;
    float edge=smoothstep(0.0,max(fwidth(separation)*.68,1e-10),separation);
    gl_FragColor = vec4(mix(skyColor,displayColor,edge), 1.0);
  }
`;

function displayStarGeometry(
  orbit: OpticalOrbitBracket, time: number, latitude: number, longitude: number,
  observerRadiusM: number, stars: OpticalStar[],
): { direction: Vec3; angle: number; altitude: number }[] {
  const [start, end] = orbit.times_s;
  const t = Math.max(start, Math.min(end, time));
  const fraction = (t - start) / (end - start);
  const basis = planetSurfaceBasis(
    orbit.rotation_axis, latitude, longitude, orbit.longitude_phase_rad + orbit.rotation_rate_rad_s * t,
  );
  return stars.map((star, index) => {
    const before = orbit.relative_positions_m[0][index]!;
    const after = orbit.relative_positions_m[1][index]!;
    const relative = before.map((value, i) => value + fraction * (after[i]! - value)) as Vec3;
    const local: Vec3 = [
      dot(relative, basis.east), dot(relative, basis.up) - observerRadiusM, dot(relative, basis.north),
    ];
    const direction = normalize(local);
    return {
      direction, angle: stellarAngularRadius(star.radius_m, Math.hypot(...local)),
      altitude: Math.asin(Math.max(-1, Math.min(1, direction[1]))),
    };
  });
}

function fade(display: Vec3, target: Vec3, fraction: number): Vec3 {
  return display.map((channel, i) => {
    const difference = target[i]! - channel;
    return Math.abs(difference) < 1e-5 ? target[i]! : channel + fraction * difference;
  }) as Vec3;
}

export class OpticalSkyVisual {
  private readonly lights;
  private readonly discs;
  private readonly ambient;
  private readonly presentation:SkyPresentation;
  private target: OpticalFrame | null = null;
  private skyColor: Vec3 = [...BLACK];

  constructor(private readonly scene: Scene,private readonly reference=false) {
    this.presentation=new SkyPresentation(scene,reference);
    this.ambient = new HemisphericLight('molecular-sky', Vector3.Up(), scene);
    this.ambient.intensity = 0;
    this.lights = Array.from({length: 3}, (_, index) => {
      const light = new DirectionalLight('star-light-' + index, new Vector3(0, -1, 0), scene);
      light.intensity = 0;
      return light;
    });
    this.discs = Array.from({length: 3}, (_, index) => {
      const mesh = MeshBuilder.CreatePlane('star-disk-' + index, {size: 1}, scene);
      const material = new ShaderMaterial('star-optics-' + index, scene, {
        vertexSource, fragmentSource,
      }, {
        attributes: ['position'],
        uniforms: [
          'world', 'worldViewProjection', 'eye', 'starDirection', 'displayColor', 'skyColor', 'horizonSin',
          'radiusCos',
        ],
      });
      material.backFaceCulling = false;
      mesh.material = material;
      mesh.isPickable = false;
      mesh.isVisible = false;
      return {mesh, material, color: [...BLACK] as Vec3};
    });
  }

  setFrame(frame: OpticalFrame | null) {
    this.target = frame?.status === 'PARAMETERIZED' ? frame : null;
    if (this.target === null) {
      this.skyColor = [...BLACK];
      for (const disk of this.discs) disk.color = [...BLACK];
    }
    const skyLinear = this.target?.sky.linear_srgb ?? BLACK;
    const skyPeak = Math.max(...skyLinear, 0);
    this.ambient.diffuse.set(...skyLinear.map(c => Math.max(0, c) / (skyPeak || 1)) as Vec3);
    this.ambient.intensity = Math.min(.4, skyPeak / 100);
    for (const [index, light] of this.lights.entries()) {
      const linear = this.target?.stars[index]?.direct.linear_srgb ?? BLACK;
      const peak = Math.max(...linear, 0);
      const chromaticity=linear.map(c=>Math.max(0,c)/(peak||1));
      // A bounded art-mode white balance leaves the diagnostic sky and disk radiometry intact.
      light.diffuse.set(...chromaticity.map((c,i)=>peak>0&&!this.reference?
        c*.83+[1,.94,.87][i]!*.17:c) as Vec3);
    }
  }

  render(
    dt: number, time: number, latitude: number, longitude: number, heightM: number, eye: Vector3,
  ): string[] {
    const target = this.target;
    // Pure display easing. Wavelength integration and color mapping are server-side.
    const fadeFraction = -Math.expm1(-dt / 0.12);
    this.skyColor = fade(this.skyColor, target?.sky.display_srgb ?? BLACK, fadeFraction);
    this.scene.clearColor.set(...this.skyColor, 1);
    this.scene.fogColor.set(...this.skyColor);
    const radius = target?.planet_radius_m ?? 1;
    const horizon = -Math.acos(radius / (radius + Math.max(0, heightM)));
    const geometries = target ? displayStarGeometry(
      target.source.display_orbit, time, latitude, longitude, radius + heightM, target.stars,
    ) : [];
    const text = [];
    for (const [index, disk] of this.discs.entries()) {
      const light = this.lights[index]!;
      const star = target?.stars[index];
      if (!star || !target) {
        light.intensity = 0;
        disk.mesh.isVisible = false;
        continue;
      }
      const geometry = geometries[index]!;
      const direction = new Vector3(...geometry.direction);
      light.direction.copyFrom(direction).negateInPlace();
      const aboveLimb = geometry.altitude + geometry.angle > horizon;
      light.intensity = aboveLimb && star.display_disk ? Math.min(
        this.reference?4:2.4, Math.max(0, Math.sin(geometry.altitude) + geometry.angle * .25)
          * star.geometric_visible_disk_fraction * star.direct.xyz[1] / 150,
      ) : 0;
      disk.mesh.isVisible = aboveLimb && star.display_disk;
      disk.color = disk.mesh.isVisible
        ? fade(disk.color, star.composited_display_srgb, fadeFraction) : [...BLACK];
      if (disk.mesh.isVisible) {
        disk.mesh.position.copyFrom(eye).addInPlace(direction.scale(DISK_RANGE_M));
        disk.mesh.lookAt(eye);
        disk.mesh.scaling.setAll(2 * Math.tan(geometry.angle) * DISK_RANGE_M);
        disk.material.setVector3('eye', eye);
        disk.material.setVector3('starDirection', direction);
        disk.material.setColor3('displayColor', new Color3(...disk.color));
        disk.material.setColor3('skyColor',new Color3(...this.skyColor));
        disk.material.setFloat('horizonSin', Math.sin(horizon));
        disk.material.setFloat('radiusCos', Math.cos(geometry.angle));
      }
      const degrees = 180 / Math.PI;
      text.push(star.id + ' ' + star.effective_temperature_k.toFixed(0) + ' K'
        + ' 高度 ' + (geometry.altitude * degrees).toFixed(1) + '°'
        + ' 直径 ' + (2 * geometry.angle * degrees).toFixed(3) + '°'
        + ' 透过率 ' + (star.disk_averaged_transmission?.toFixed(3) ?? '不可用'));
    }
    if(!this.reference){
      // Local indirect light represents illuminated ground in shadow, including on airless worlds.
      const key=Math.max(...this.lights.map(light=>light.intensity));
      const sky=this.target?.sky.linear_srgb??BLACK;
      const skyPeak=Math.max(...sky);
      const bounce=Math.min(.18,key*.15);
      const skyFill=Math.min(.43,Math.sqrt(skyPeak)*.18);
      this.ambient.intensity=Math.min(.54,skyFill+bounce);
      const color=sky.map((value,i)=>{
        const local=([1,.87,.74][i]!*.55+value/(skyPeak||1)*.45)*skyFill;
        return (local+[.92,.79,.61][i]!*bounce)/Math.max(.001,this.ambient.intensity);
      }) as Vec3;
      this.ambient.diffuse.set(...color);
      this.ambient.groundColor.set(.40,.33,.25);
    }
    this.presentation.update(this.skyColor,eye,this.lights);
    return text;
  }

  setQuality(quality:number){this.presentation.setQuality(quality)}
  get starLights(){return this.lights}
  cloudLightColors(atOrbit:boolean):Vec3[]{
    return this.target?.stars.map(star=>{
      const channels=(atOrbit?star.intrinsic:star.direct).linear_srgb;
      const peak=Math.max(0,...channels);
      return channels.map(channel=>peak?Math.max(0,channel)/peak:0) as Vec3;
    })??[];
  }
  get waterGlints(){
    return this.target?.stars.map((star,i)=>{
      const ray=this.lights[i]!.direction;
      const direction:Vec3=[-ray.x,-ray.y,-ray.z];
      const color=star.display_disk?star.direct.display_srgb:[0,0,0] as Vec3;
      return {direction,color};
    })??[];
  }
  get displaySky(){return this.skyColor}

  diagnostics() {
    return {
      opticsHash: this.target?.optics_sha256 ?? null,
      sky: this.skyColor,
      stars: this.discs.map(d => ({color: d.color, visible: d.mesh.isVisible})),
    };
  }
}
