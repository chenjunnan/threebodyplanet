interface RequestSample {
  completedMs: number;
  route: string;
  status: number | null;
  aborted: boolean;
  durationMs: number;
  bytes: number | null;
  jsonParseMs: number | null;
  serverTiming: {name: string; durationMs: number}[];
}

const enabled = new URLSearchParams(location.search).get('diagnostics') === '1';
const samples: RequestSample[] = [];
const capacity = 4096;
let nextIndex = 0;

export async function scienceJson<T>(url: string, init?: RequestInit): Promise<T> {
  if (!enabled) {
    const response = await fetch(url, init);
    if (!response.ok) throw Error(String(response.status) + ' ' + await response.text());
    return response.json() as Promise<T>;
  }

  const start = performance.now();
  let status: number | null = null;
  let bytes: number | null = null;
  let jsonParseMs: number | null = null;
  let serverTiming: RequestSample['serverTiming'] = [];
  try {
    const response = await fetch(url, init);
    status = response.status;
    const body = await response.text();
    const timing = performance.getEntriesByName(response.url, 'resource').at(-1) as
      PerformanceResourceTiming | undefined;
    bytes = timing?.decodedBodySize || new TextEncoder().encode(body).byteLength;
    serverTiming = timing?.serverTiming.map(entry => ({
      name: entry.name, durationMs: entry.duration,
    })) ?? [];
    if (!response.ok) throw Error(String(response.status) + ' ' + body);
    const parseStart = performance.now();
    try {
      return JSON.parse(body) as T;
    } finally {
      jsonParseMs = performance.now() - parseStart;
    }
  } finally {
    // The report stores operation names only, without URLs, queries or request bodies.
    const route = url.split('?')[0]?.split('/').at(-1) ?? 'unknown';
    const completedMs = performance.now();
    samples[nextIndex++ % capacity] = {
      completedMs, route, status, aborted: !!init?.signal?.aborted,
      durationMs: completedMs - start, bytes, jsonParseMs, serverTiming,
    };
  }
}

export function recentScienceRequests(fromMs: number) {
  return samples.filter(sample => sample.completedMs >= fromMs)
    .sort((first, second) => first.completedMs - second.completedMs);
}
