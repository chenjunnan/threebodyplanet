/** Hardware scaling is separate from material/terrain quality and simulation clocks. */
export class AdaptiveResolution {
  private elapsed = 0;
  private average = 0;
  private samples = 0;
  private scale = 1;

  private readonly windowMs: number;

  constructor(windowMs = 2400) { this.windowMs = windowMs; }

  reset() {
    this.elapsed = this.average = this.samples = 0;
    this.scale = 1;
  }

  sample(frameMs: number, baseScale: number) {
    if (!Number.isFinite(frameMs) || frameMs <= 0 || frameMs > 300) {
      return baseScale * this.scale;
    }
    this.elapsed += frameMs;
    this.samples++;
    this.average += (frameMs - this.average) / this.samples;
    if (this.elapsed >= this.windowMs) {
      if (this.average > 42) this.scale = Math.min(1.6, this.scale + 0.15);
      else if (this.average < 24) this.scale = Math.max(1, this.scale - 0.10);
      this.elapsed = this.average = this.samples = 0;
    }
    return baseScale * this.scale;
  }
}
