import type { SpectralLightingSource } from './api';

export function spectralContext(
  source: SpectralLightingSource, t: number, lat: number, lon: number, height: number,
): 'current' | 'refreshing' | 'expired' {
  const seconds=Math.abs(t-source.t_s);
  const latitude=Math.abs(lat-source.latitude_deg);
  const longitude=Math.abs(((lon-source.longitude_deg+540)%360)-180);
  const vertical=Math.abs(height-source.height_m);
  if(seconds<90&&latitude<.025&&longitude<.025&&vertical<Math.max(60,Math.abs(height)*.035))return 'current';
  // Retain the last verified display sample while its replacement is in flight.
  // This window is not an extension of the scientific query's valid time.
  if(seconds<240&&latitude<.055&&longitude<.055&&vertical<Math.max(100,Math.abs(height)*.06))return 'refreshing';
  return 'expired';
}
