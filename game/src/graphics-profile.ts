export const PROFILE_EFFECTS = {
  'cloud-volume': '体积云',
  'cloud-self-shadow': '云体自阴影',
  'cloud-ground-shadow': '地表云影',
  'atmosphere': '大气雾效及 v4 散射',
  'spectral-sky': 'v4 光谱天空',
  'hdr': '线性 HDR',
  'ocean-geometry': '海面顶点波',
  'ocean-reflection': '海面反射',
  'terrain-shadow': '地形和近景阴影',
  'rock-instances': '岩石实例',
  'planet-high-detail': '轨道高精度地表',
  'science-requests': '持续科学查询',
  'post-processing': '摄影后处理',
} as const;

export type ProfileEffect = keyof typeof PROFILE_EFFECTS;

export function selectedProfile(params: URLSearchParams) {
  const requested = new Set(params.getAll('perf-off'));
  return new Set((Object.keys(PROFILE_EFFECTS) as ProfileEffect[]).filter(key => requested.has(key)));
}
