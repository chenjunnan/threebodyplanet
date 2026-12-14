import type {ClosedWaterBasin} from './closed-water-basin';
import type {RockDistributionPrior,WorldManifest} from './world-contract';
import {scienceJson as request} from './performance-requests';
import type{TerrainMode,TerrainModel,Vec3}from'./physics';
import type{MaterialProfile}from'./surface-material';
export interface RunSummary{run_id:string;world_id:string;status:string;simulation_time_s:number;available_manifests:string[]}
export interface WorldReadiness {
  run_id:string; world_id:string|null; revision_id:string|null; name:string; state:string;
  can_enter_game:boolean; coverage_s:[number,number]|null; issues:string[];
  next_action:string|null; terrain_contract_sha256?:string; initial_state_sha256?:string;
  environment_result_sha256?:string;
}
export interface Body{id:string;kind:string;mass_kg:number;radius_m:number;rotation_rate_rad_s:number|null;rotation_axis_inertial_unit:Vec3|null;luminosity_w:number|null}
export interface TrajectoryPoint{t_s:number;positions_m:Record<string,Vec3>;velocities_mps?:Record<string,Vec3>}
export interface Scenario{scenario_sha256:string;world_id:string;run_id:string;terrain_modes:TerrainMode[];terrain_model:TerrainModel;terrain_contract_sha256:string;terrain_source_semantics:string;terrain_statistics?:{landing_site:{latitude:number;longitude:number}|null};parameters:{seed:number;relief_m:number;terrain_shape_exponent:number;rotation_rate_rad_s:number|null;rotation_axis:Vec3|null;longitude_phase_rad:number};sea_level_m:number;closed_water_basin?:ClosedWaterBasin|null;cold_rock_prior?:boolean;rock_distribution_prior?:RockDistributionPrior;water_surface_visible?:boolean;has_surface_water?:boolean;radius_m:number;gravity_m_s2:number;pressure_pa:number;atmospheric_inventory_status?:'VACUUM'|'POTENTIAL_ATMOSPHERE';regions?:{elevation_m:number}[];atmospheric_optics?:{scale_height_m?:number|null;sky_display_srgb?:[number,number,number]};environment_material_profile?:MaterialProfile;integrated_environment_result_sha256:string;integrated_environment_coverage_s:[number,number]}
export interface OpticalColor { linear_srgb: Vec3; display_srgb: Vec3; xyz: Vec3 }
export interface OpticalStar {
  id: string;
  radius_m: number;
  angular_radius_rad: number;
  effective_temperature_k: number;
  geometric_visible_disk_fraction: number;
  disk_averaged_transmission: number | null;
  display_disk: boolean;
  composited_display_srgb: Vec3;
  direct: OpticalColor;
  intrinsic: OpticalColor;
}
export interface OpticalOrbitBracket {
  times_s: [number, number];
  relative_positions_m: [Vec3[], Vec3[]];
  rotation_axis: Vec3;
  rotation_rate_rad_s: number;
  longitude_phase_rad: number;
}
export interface OpticalFrame {
  model_id: 'atmospheric_optics_v3';
  status: 'PARAMETERIZED' | 'UNAVAILABLE';
  optics_sha256: string;
  warnings: string[];
  planet_radius_m: number;
  sky: OpticalColor;
  stars: OpticalStar[];
  source: {
    t_s: number;
    initial_state_sha256: string;
    result_sha256: string;
    display_orbit: OpticalOrbitBracket;
  };
}
export interface OpticalView { heightM: number; elevationDeg: number; azimuthDeg: number }
export interface SpectralSkyLut {
  size: [number,number];projection:'AZIMUTH_SIGNED_SQRT_ELEVATION';linear_srgb:number[];
}
export interface SpectralLightingSource {
  run_id:string;initial_sha256:string;environment_sha256:string;terrain_sha256:string;
  t_s:number;latitude_deg:number;longitude_deg:number;height_m:number;
  optical_surface_altitude_m:number;
}
export interface SpectralStar {
  id:string; elevation_deg:number; angular_radius_rad:number; direction_enu:Vec3;
  visible_disk_fraction:number; direct_color:OpticalColor;incident_color:OpticalColor;
}
export interface SpectralLightingFrame {
  model:'atmospheric_optics_v4';quality:'CLEAR_MOLECULAR_SINGLE_SCATTER'|'VACUUM';
  source:SpectralLightingSource;stars:SpectralStar[];sky_view:SpectralSkyLut;
  optics_sha256:string;limitations:Record<string,string>;
}
export function spectralLighting(run:string,t:number,lat:number,lon:number,height:number,signal:AbortSignal){
  const query=new URLSearchParams({t_s:String(t),latitude_deg:String(lat),longitude_deg:String(lon),
    height_m:String(height),sky_view:'1'});
  return request<{source:SpectralLightingSource;optics:SpectralLightingFrame|{
    model:'atmospheric_optics_v4';quality:'UNAVAILABLE';reason:string;
  }}>('/api/v1/environment/'+encodeURIComponent(run)+'/spectrum?'+query,{signal});
}
export interface SurfaceWaveBand {
  wavelength_m:number;east:number;north:number;angular_frequency_rad_s:number;amplitude_m:number;
}
export interface SurfaceDynamics {
  model:'p2310_wind_spectrum_v1';quality:'PARAMETERIZED_DISPLAY'|'CALM'|'UNAVAILABLE';
  source:{run_id:string;environment_sha256:string;terrain_sha256:string;t_s:number};
  latitude_deg?:number;longitude_deg?:number;bands:SurfaceWaveBand[];dynamics_sha256?:string;
  wind_stress_pa?:number;fetch_sampled_m?:number;wind_duration_s?:number;reason?:string;
}
export interface ProceduralEnvironment {
  model:'p2310_procedural_environment_v1';
  quality:'PROCEDURAL_GAMEPLAY_PRIOR';
  nonwater_liquids:{candidates:{formula:string;status:string}[]};
  water_weather:{state?:'CLEAR'|'CLOUDY'|'RAIN_LIKE'|'SNOW_LIKE'};
  volcanic_vent:{selected?:boolean;probability?:number;type?:'MAGMATIC'|'CRYOVOLCANIC'};
}
export interface EnvironmentPoint{procedural_environment?:ProceduralEnvironment;surface_dynamics?:SurfaceDynamics|null;atmospheric_optics_v3?:OpticalFrame;grid_source?:{grid:[number,number];cell_id:number};t_s:number;latitude_deg:number;longitude_deg:number;surface_temperature_k?:number;air_temperature_k?:number;surface_pressure_pa?:number;relative_humidity?:number;wind_east_m_s?:number;wind_north_m_s?:number;cloud_fraction?:number;precipitation_rate_kg_m2_s?:number;weather_events?:unknown[];surface_material?:unknown;[key:string]:unknown}
export const listRuns=async()=>(await request<{worlds:WorldReadiness[]}>('/api/v1/worlds/catalog')).worlds;
export const worldReadiness=(run:string,signal?:AbortSignal)=>request<WorldReadiness&{trashed?:boolean}>(
  '/api/v1/worlds/'+encodeURIComponent(run)+'/readiness',{signal});
export const worldManifest=(run:string, signal?:AbortSignal)=>request<WorldManifest>(
  '/api/v1/worlds/'+encodeURIComponent(run)+'/manifest',{signal});
export const bodies=(run:string)=>request<{initial_state_sha256:string;bodies:Body[]}>('/api/v1/runs/'+encodeURIComponent(run)+'/bodies');
export const trajectory=(run:string,maxPoints=2)=>request<{samples:TrajectoryPoint[];range_start_s:number;range_end_s:number;data_status:string}>('/api/v1/runs/'+encodeURIComponent(run)+'/trajectory?max_points='+maxPoints);
export const scenario=(run:string,t:number)=>request<Scenario>('/api/v1/game/worlds/'+encodeURIComponent(run)+'/scenario?t_s='+encodeURIComponent(String(t)));
export function environmentPoint(run: string, t: number, lat: number, lon: number, view?: OpticalView, signal?: AbortSignal, dynamics=false) {
  const query = new URLSearchParams({t_s: String(t), latitude_deg: String(lat), longitude_deg: String(lon)});
  if(dynamics)query.set('surface_dynamics','1');
  if (view) {
    query.set('observer_height_m', String(view.heightM));
    query.set('view_elevation_deg', String(view.elevationDeg));
    query.set('view_azimuth_deg', String(view.azimuthDeg));
  }
  return request<EnvironmentPoint>('/api/v1/environment/' + encodeURIComponent(run) + '/point?' + query, {signal});
}
