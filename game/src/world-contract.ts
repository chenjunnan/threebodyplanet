export interface WorldManifest {
  rock_distribution_prior?:RockDistributionPrior;
  schema_version: string;
  world_id: string;
  revision_id: string | null;
  run_id: string;
  initial_state_sha256: string;
  orbit_sha256: string;
  environment_sha256: string;
  terrain_contract_sha256: string;
  scientific_model_versions: Record<string, string>;
  scientific_time_range: {start_s: number; end_s: number; time_origin: string};
  stellar_body_ids: readonly string[];
}

interface ReadinessIdentity {
  world_id: string | null;
  revision_id: string | null;
  run_id: string;
  initial_state_sha256?: string;
  environment_result_sha256?: string;
  terrain_contract_sha256?: string;
}

const sha256 = /^[a-f0-9]{64}$/;
const stars = ['star-1', 'star-2', 'star-3'];

export function validateManifest(value: WorldManifest, expected: ReadinessIdentity) {
  if (value.schema_version !== '1.0.0') throw Error('UNSUPPORTED_WORLD_MANIFEST');
  const range = value.scientific_time_range;
  if (value.run_id !== expected.run_id || value.world_id !== expected.world_id ||
      value.revision_id !== expected.revision_id ||
      value.initial_state_sha256 !== expected.initial_state_sha256 ||
      value.environment_sha256 !== expected.environment_result_sha256 ||
      value.terrain_contract_sha256 !== expected.terrain_contract_sha256 ||
      ![value.initial_state_sha256, value.orbit_sha256, value.environment_sha256,
        value.terrain_contract_sha256].every(hash => sha256.test(hash)) ||
      !Number.isFinite(range.start_s) || !Number.isFinite(range.end_s) || range.start_s >= range.end_s ||
      range.time_origin !== 'M5A_RUN_T0' ||
      value.stellar_body_ids.join('/') !== stars.join('/')) {
    throw Error('WORLD_MANIFEST_SOURCE_MISMATCH');
  }
  return value;
}

export interface FieldDescriptor {
  schema_version: string;
  data_type: string;
  shape: [number, number];
  axis_order: string[];
  byte_order: string;
  compression: string;
  units: string[];
  source_sha256: string;
  payload_sha256: string;
  frame: string;
  body_ids: string[];
  offset: number;
  total_samples: number;
}

export async function decodeOrbitField(data: ArrayBuffer, field: FieldDescriptor, expectedSource: string) {
  const [rows, columns] = field.shape;
  if (field.schema_version !== '1.0.0' || field.data_type !== 'float64' ||
      field.byte_order !== 'little' || field.compression !== 'none' ||
      field.frame !== 'PLANET_CENTRED_INERTIAL' || field.axis_order.join('/') !== 'sample/field' ||
      field.body_ids.join('/') !== stars.join('/') || columns !== 10 ||
      field.units.join('/') !== ['s', ...Array(9).fill('m')].join('/') ||
      field.source_sha256 !== expectedSource || !sha256.test(expectedSource) ||
      !Number.isSafeInteger(field.offset) || field.offset < 0 ||
      !Number.isSafeInteger(field.total_samples) || field.offset + rows > field.total_samples ||
      !Number.isSafeInteger(rows) || rows < 1 || rows > 4096 ||
      rows * columns * 8 !== data.byteLength) {
    throw Error('INVALID_ORBIT_FIELD');
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  const actual = Array.from(digest, value => value.toString(16).padStart(2, '0')).join('');
  if (field.payload_sha256 !== actual) throw Error('ORBIT_PAYLOAD_HASH_MISMATCH');
  const view = new DataView(data);
  const values = Float64Array.from({length: rows * columns}, (_, index) => view.getFloat64(index * 8, true));
  if (!values.every(Number.isFinite)) throw Error('NONFINITE_ORBIT_FIELD');
  for (let row = 1; row < rows; row++) {
    if (values[row * columns]! <= values[(row - 1) * columns]!) throw Error('NONMONOTONIC_ORBIT_FIELD');
  }
  return values;
}

export interface RockDistributionPrior {
  model:'p2310_cold_rock_distribution_v1';
  quality:'PROCEDURAL_VISUAL_PRIOR';
  terrain_sha256:string;
  definition_sha256:string;
  ice_candidate_modulus:number;
  ice_candidate_remainder:number;
  source_sha256:string;
}

export async function validateRockPrior(manifest:WorldManifest, prior?:RockDistributionPrior){
  const expected=manifest.rock_distribution_prior;
  if(!expected&&!prior)return;
  if(!expected||!prior||prior.model!=='p2310_cold_rock_distribution_v1'||
     prior.quality!=='PROCEDURAL_VISUAL_PRIOR'||prior.terrain_sha256!==manifest.terrain_contract_sha256||
     !sha256.test(prior.definition_sha256)||prior.definition_sha256.slice(0,16)!==manifest.revision_id||
     prior.ice_candidate_modulus!==4||prior.ice_candidate_remainder!==0||
     Object.keys(expected).length!==Object.keys(prior).length||
     Object.keys(expected).some(k=>expected[k as keyof RockDistributionPrior]!==prior[k as keyof RockDistributionPrior])){
    throw Error('ROCK_PRIOR_SOURCE_MISMATCH');
  }
  const {source_sha256,...fields}=prior;
  const bytes=new TextEncoder().encode(JSON.stringify(fields,Object.keys(fields).sort()));
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  const hash=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  if(hash!==source_sha256)throw Error('ROCK_PRIOR_HASH_MISMATCH');
}
