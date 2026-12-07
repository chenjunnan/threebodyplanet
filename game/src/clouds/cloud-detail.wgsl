@group(0) @binding(0) var<storage, read> grain: array<f32>;
@group(0) @binding(1) var<storage, read_write> detail: array<u32>;

fn erosion(index: u32, edge: u32) -> u32 {
  let p = vec3<f32>(vec3<u32>(index % edge, index / edge % edge, index / (edge * edge))) * 6.0 / f32(edge);
  let cell = vec3<i32>(floor(p));
  var nearest = 3.0;
  for (var z = -1; z <= 1; z++) {
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        let other = cell + vec3<i32>(x, y, z);
        let periodic = (other + vec3<i32>(6)) % vec3<i32>(6);
        let i = u32(3 * ((periodic.z * 6 + periodic.y) * 6 + periodic.x));
        let delta = vec3<f32>(other) + vec3<f32>(grain[i], grain[i + 1u], grain[i + 2u]) - p;
        nearest = min(nearest, dot(delta, delta));
      }
    }
  }
  return u32(floor(255.0 * max(0.0, 1.0 - sqrt(nearest)) + 0.5));
}

@compute @workgroup_size(8, 4, 2)
fn main(@builtin(global_invocation_id) id: vec3<u32>, @builtin(num_workgroups) groups: vec3<u32>) {
  let edge = groups.z * 2u;
  let index = (id.z * edge + id.y) * edge + id.x * 4u;
  detail[index / 4u] = erosion(index, edge) | (erosion(index + 1u, edge) << 8) |
                      (erosion(index + 2u, edge) << 16) | (erosion(index + 3u, edge) << 24);
}
