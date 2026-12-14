import { spectralContext } from './spectral-context';
import { Constants } from '@babylonjs/core/Engines/constants';
import { RenderingGroup } from '@babylonjs/core/Rendering/renderingGroup';
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial';
import { Color3, Vector3 } from '@babylonjs/core/Maths/math';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import type { Scene } from '@babylonjs/core/scene';

import {SkyPresentation} from './sky-presentation';
import {mapSpectralRadiance, SKY_WHITE, SpectralSkyView} from './spectral-sky-view';
import {LinearSceneOutput} from './linear-scene-output';

import type { OpticalFrame, OpticalOrbitBracket, OpticalStar, SpectralLightingFrame } from './api';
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
  uniform float horizonSin;
  uniform float radiusChord;
  void main() {
    vec3 ray = normalize(worldPosition - eye);
    // Chord distance retains precision for angular radii too small for cos(angle).
    float diskEdge = radiusChord - length(ray - starDirection);
    float limbEdge = ray.y - horizonSin;
    float diskCoverage = clamp(.5 + diskEdge / max(fwidth(diskEdge),1e-7),0.,1.);
    float limbCoverage = clamp(.5 + limbEdge / max(fwidth(limbEdge),1e-7),0.,1.);
    gl_FragColor = vec4(displayColor,min(diskCoverage,limbCoverage));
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
  private readonly spectralView:SpectralSkyView;
  private readonly output:LinearSceneOutput;
  private target: OpticalFrame | null = null;
  private spectral:SpectralLightingFrame|null=null;
  private applied:SpectralLightingFrame|null=null;
  private spectralAmbient:Vec3=[0,0,0];
  private targetAmbient:Vec3=[0,0,0];
  private spectralFreshness:'current'|'refreshing'|'expired'='expired';
  private spectralReason='PENDING';
  private orbitalView=false;
  private vacuum=false;
  private skyColor: Vec3 = [...BLACK];

  constructor(private readonly scene: Scene,private readonly reference=false) {
    this.presentation=new SkyPresentation(scene,reference);
    this.spectralView=new SpectralSkyView(scene);
    // Draw the full-screen background before any opaque terrain or stars.
    // A synthetic depth near the far plane can overlap real horizon geometry.
    scene.setRenderingOrder(0,(first,second)=>{
      const firstSky=first.getMesh().metadata?.skyBackground===true;
      const secondSky=second.getMesh().metadata?.skyBackground===true;
      return Number(secondSky)-Number(firstSky)||RenderingGroup.PainterSortCompare(first,second);
    });
    this.output=new LinearSceneOutput(scene,scene.activeCamera!);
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
          'world', 'worldViewProjection', 'eye', 'starDirection', 'displayColor', 'horizonSin', 'radiusChord',
        ],
        needAlphaBlending: true,
      });
      material.backFaceCulling = false;
      material.disableDepthWrite = true;
      mesh.material = material;
      // Blend over the directional sky and behind other transparent layers.
      mesh.alphaIndex = -1;
      mesh.isPickable = false;
      mesh.isVisible = false;
      return {mesh, material, color: [...BLACK] as Vec3};
    });
  }

  setVacuum(vacuum:boolean){this.vacuum=vacuum}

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

  setSpectral(frame:SpectralLightingFrame|null,reason='PENDING'){
    const continuous=!!this.spectral&&!!this.applied;
    this.spectral=frame;
    this.spectralReason=reason;
    if(!frame)return;
    this.spectralView.setLut(frame.sky_view,continuous);
    const [w,h]=frame.sky_view.size;
    const sum:Vec3=[0,0,0];
    let total=0;
    for(let y=h/2;y<h;y++){
      const s=2*(y+.5)/h-1, elevation=s*s*Math.PI/2;
      const weight=s*Math.cos(elevation)*Math.sin(elevation);
      total+=weight*w;
      for(let x=0;x<w;x++)for(let c=0;c<3;c++){
        sum[c]=(sum[c]??0)+frame.sky_view.linear_srgb[3*(y*w+x)+c]!*weight;
      }
    }
    this.targetAmbient=sum.map(value=>Math.max(0,value/total)) as Vec3;
    if(!continuous)this.spectralAmbient=this.targetAmbient;
  }

  markSpectralRefreshFailed(reason:string){this.spectralReason=reason;}

  render(
    dt: number, time: number, latitude: number, longitude: number, heightM: number, eye: Vector3,
    allowHdr=true,autoExposure=false,
  ): string[] {
    const target = this.target;
    this.orbitalView=false;
    const frame=this.spectral, source=frame?.source;
    this.spectralFreshness=source?spectralContext(source,time,latitude,longitude,heightM):'expired';
    const usable=!this.reference&&this.spectralFreshness!=='expired';
    const previous=this.applied;
    this.applied=usable?frame:null;
    if(previous&&!this.applied&&target)this.setFrame(target);
    const spectral=this.applied;
    this.spectralAmbient=fade(this.spectralAmbient,this.targetAmbient,-Math.expm1(-dt/.16));
    const hdr=this.output.update(!!spectral&&allowHdr,dt,
      Math.max(...this.spectralAmbient)/SKY_WHITE,autoExposure);
    // Pure display easing. Wavelength integration and color mapping are server-side.
    const fadeFraction = -Math.expm1(-dt / 0.12);
    const sky=this.vacuum?BLACK:spectral?mapSpectralRadiance(this.spectralAmbient):target?.sky.display_srgb??BLACK;
    this.skyColor = fade(this.skyColor, sky, fadeFraction);
    const frameSky=this.vacuum?BLACK:hdr?this.spectralAmbient.map(x=>x/SKY_WHITE) as Vec3:this.skyColor;
    this.scene.clearColor.set(...frameSky, 1);
    let fog=frameSky;
    if(spectral){
      const view=this.scene.activeCamera?.getDirection(Vector3.Forward());
      const [columns,rows]=spectral.sky_view.size;
      const azimuth=Math.atan2(view?.x??0,view?.z??1)/(2*Math.PI);
      const column=Math.floor((azimuth-Math.floor(azimuth))*columns);
      const index=3*(columns*(rows/2)+column);
      const horizon=spectral.sky_view.linear_srgb.slice(index,index+3);
      if(hdr){
        const scale=Math.min(1/SKY_WHITE,Math.max(...frameSky,0)/Math.max(.001,...horizon));
        fog=frameSky.map((value,i)=>.7*value+.3*Math.max(0,horizon[i]!)*scale) as Vec3;
      }else fog=fade(frameSky,mapSpectralRadiance(horizon),.28);
    }
    this.scene.fogColor.set(...fog);
    const radius = target?.planet_radius_m ?? 1;
    const base=radius+(spectral?.source.optical_surface_altitude_m??0);
    const horizon = -Math.acos(Math.min(1,base / (radius + heightM)));
    const geometries = target ? displayStarGeometry(
      target.source.display_orbit, time, latitude, longitude, radius + heightM, target.stars,
    ) : [];
    const pixelTangent = 2 * Math.tan((this.scene.activeCamera?.fov ?? 1.05) / 2)
      / Math.max(1,this.scene.getEngine().getRenderHeight());
    const text = [];
    for (const [index, disk] of this.discs.entries()) {
      const light = this.lights[index]!;
      const star = target?.stars[index];
      const spectralStar=spectral?.stars[index];
      if (!star || !target) {
        light.intensity = 0;
        disk.mesh.isVisible = false;
        continue;
      }
      const geometry = geometries[index]!;
      const direction = new Vector3(...geometry.direction);
      light.direction.copyFrom(direction).negateInPlace();
      const aboveLimb = geometry.altitude + geometry.angle > horizon;
      const diskVisible=aboveLimb&&(spectralStar?spectralStar.visible_disk_fraction>0:star.display_disk);
      if(spectralStar){
        const linear=spectralStar.direct_color.linear_srgb;
        const peak=Math.max(0,...linear);
        light.diffuse.set(...linear.map(x=>Math.max(0,x)/(peak||1)) as Vec3);
        light.intensity=diskVisible?peak/170:0;
      }else light.intensity = aboveLimb && star.display_disk ? Math.min(
        this.reference?4:2.4, Math.max(0, Math.sin(geometry.altitude) + geometry.angle * .25)
          * star.geometric_visible_disk_fraction * star.direct.xyz[1] / 150,
      ) : 0;
      disk.mesh.isVisible = diskVisible;
      const area=spectralStar?Math.PI*spectralStar.angular_radius_rad**2*
        Math.max(.001,spectralStar.visible_disk_fraction):1;
      const physical=spectralStar?.direct_color.linear_srgb.map(value=>value/area);
      const diskColor=physical?(hdr?physical.map(value=>Math.max(0,value)/
        Math.max(SKY_WHITE,Math.max(...physical)/24)) as Vec3:mapSpectralRadiance(physical)):
        star.composited_display_srgb;
      disk.color = disk.mesh.isVisible
        ? fade(disk.color, diskColor, fadeFraction) : [...BLACK];
      if (disk.mesh.isVisible) {
        disk.mesh.position.copyFrom(eye).addInPlace(direction.scale(DISK_RANGE_M));
        disk.mesh.lookAt(eye);
        // Leave room for the filtered edge outside the exact angular disc.
        disk.mesh.scaling.setAll(2 * (Math.tan(geometry.angle) + pixelTangent) * DISK_RANGE_M);
        // V4 supplies direct radiance. The legacy colour already includes the sky.
        disk.material.alphaMode = spectralStar ? Constants.ALPHA_ADD : Constants.ALPHA_COMBINE;
        disk.material.setVector3('eye', eye);
        disk.material.setVector3('starDirection', direction);
        disk.material.setColor3('displayColor', new Color3(...disk.color));
        disk.material.setFloat('horizonSin', Math.sin(horizon));
        disk.material.setFloat('radiusChord', 2 * Math.sin(geometry.angle / 2));
      }
      const degrees = 180 / Math.PI;
      text.push(star.id + ' ' + star.effective_temperature_k.toFixed(0) + ' K'
        + ' 高度 ' + (geometry.altitude * degrees).toFixed(1) + '°'
        + ' 直径 ' + (2 * geometry.angle * degrees).toFixed(3) + '°'
        + ' 透过率 ' + (star.disk_averaged_transmission?.toFixed(3) ?? '不可用'));
    }
    if(spectral){
      const peak=Math.max(...this.spectralAmbient,0);
      this.ambient.diffuse.set(...this.spectralAmbient.map(value=>value/(peak||1)) as Vec3);
      this.ambient.intensity=peak*.09;
      this.ambient.groundColor.set(.16,.16,.16);
    }else if(!this.reference){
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
    this.presentation.update(this.skyColor,eye,this.lights,this.vacuum||!!spectral);
    this.spectralView.update(!this.vacuum&&!!spectral,hdr,dt);
    return text;
  }

  setQuality(quality:number){this.presentation.setQuality(quality)}
  get starLights(){return this.lights}
  cloudLightColors(atOrbit:boolean):Vec3[]{
    return this.target?.stars.map(star=>{
      const source=this.applied?.stars.find(entry=>entry.id===star.id);
      const channels=(source?(atOrbit?source.incident_color:source.direct_color):
        (atOrbit?star.intrinsic:star.direct)).linear_srgb;
      const peak=Math.max(0,...channels);
      return channels.map(channel=>peak?Math.max(0,channel)/peak:0) as Vec3;
    })??[];
  }
  get waterGlints(){
    return this.target?.stars.map((star,i)=>{
      const ray=this.lights[i]!.direction;
      const direction:Vec3=[-ray.x,-ray.y,-ray.z];
      const spectral=this.applied?.stars[i];
      const color=spectral?(spectral.visible_disk_fraction>0?
        spectral.direct_color.linear_srgb.map(x=>Math.max(0,x)/170) as Vec3:BLACK):
        star.display_disk?star.direct.display_srgb:BLACK;
      return {direction,color};
    })??[];
  }
  get surfaceBounce(){
    const visibleFlux=Math.max(...this.lights.map(light=>light.intensity),0);
    const skyPeak=Math.max(...this.skyLighting,0);
    return .23*(1-Math.exp(-visibleFlux*.75-skyPeak*1.8));
  }
  get skyLighting(){return this.applied?this.spectralAmbient.map(x=>x/SKY_WHITE) as Vec3:this.skyColor}
  get skyReflection(){return this.applied?this.spectralView.reflectionTexture:null}
  disableLocalRendering(){
    this.output.update(false);this.spectralView.update(false);this.applied=null;this.orbitalView=true;
  }
  get actualModel(){return this.orbitalView?(this.vacuum?'vacuum_direct_stellar':'orbital_atmosphere_proxy'):
    this.applied?.model??this.target?.model_id??null}
  get fallbackReason(){
    if(this.orbitalView)return this.vacuum?null:'V4_LOCAL_VIEW_ONLY';
    if(this.applied)return this.spectralFreshness==='refreshing'?'V4_REFRESH_PENDING':null;
    if(this.reference)return 'REFERENCE_MODE';
    return this.spectral?'V4_CONTEXT_STALE':this.spectralReason;
  }

  diagnostics() {
    return {
      opticsHash: this.target?.optics_sha256 ?? null,
      actualOpticsHash:this.applied?.optics_sha256??this.target?.optics_sha256??null,
      actualModel:this.actualModel,fallbackReason:this.fallbackReason,
      skyViewTexture:this.applied?this.spectralView.textureSize:null,
      exposureWhite:this.applied?SKY_WHITE:null, output:this.output.state,
      sky: this.skyColor,
      stars: this.discs.map(d => ({color: d.color, visible: d.mesh.isVisible})),
    };
  }
}
