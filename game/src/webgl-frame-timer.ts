interface DisjointTimerQuery {
  readonly TIME_ELAPSED_EXT: number;
  readonly GPU_DISJOINT_EXT: number;
}

/** At most four outstanding queries, never read GPU results before availability. */
export class WebGLFrameTimer {
  private active: WebGLQuery | null = null;
  private readonly pending: WebGLQuery[] = [];

  private readonly gl: WebGL2RenderingContext;
  private readonly ext: DisjointTimerQuery;

  private constructor(gl: WebGL2RenderingContext, ext: DisjointTimerQuery) {
    this.gl = gl;
    this.ext = ext;
  }

  static create(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2');
    const ext = gl?.getExtension('EXT_disjoint_timer_query_webgl2') as DisjointTimerQuery | null;
    return gl && ext ? new WebGLFrameTimer(gl, ext) : null;
  }

  begin() {
    if (this.active || this.pending.length >= 4 || this.gl.isContextLost()) return;
    this.active = this.gl.createQuery();
    if (this.active) this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, this.active);
  }

  end() {
    if (this.active) {
      this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
      this.pending.push(this.active);
      this.active = null;
    }
    if (this.gl.isContextLost() || this.gl.getParameter(this.ext.GPU_DISJOINT_EXT)) {
      this.dispose();
      return [];
    }
    const samples: number[] = [];
    while (this.pending.length) {
      const query = this.pending[0]!;
      if (!this.gl.getQueryParameter(query, this.gl.QUERY_RESULT_AVAILABLE)) break;
      const elapsed = this.gl.getQueryParameter(query, this.gl.QUERY_RESULT) as number;
      this.gl.deleteQuery(query);
      this.pending.shift();
      if (elapsed > 0 && Number.isFinite(elapsed)) samples.push(elapsed / 1e6);
    }
    return samples;
  }

  dispose() {
    if (this.active) {
      this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
      this.gl.deleteQuery(this.active);
      this.active = null;
    }
    for (const query of this.pending) this.gl.deleteQuery(query);
    this.pending.length = 0;
  }
}
