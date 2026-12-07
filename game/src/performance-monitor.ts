import '@babylonjs/core/Engines/AbstractEngine/abstractEngine.timeQuery';
import '@babylonjs/core/Engines/Extensions/engine.query';
import { EngineInstrumentation } from '@babylonjs/core/Instrumentation/engineInstrumentation';
import { SceneInstrumentation } from '@babylonjs/core/Instrumentation/sceneInstrumentation';
import type { Scene } from '@babylonjs/core/scene';
import { recentScienceRequests } from './performance-requests';
import { WebGLFrameTimer } from './webgl-frame-timer';

function percentile(values:readonly number[],q:number){
  const ordered=[...values].sort((a,b)=>a-b);
  return ordered[Math.floor((ordered.length-1)*q)]??null;
}
function track(values:number[],sample:number){
  values.push(sample);if(values.length>360)values.shift();
}

interface FrameSample {
  atMs: number;
  intervalMs: number;
  updateMs: number;
  renderSubmitMs: number;
  inputToSubmitMs: number | null;
}

export class PerformanceMonitor {
  private readonly sceneCounter;
  private readonly engineCounter;
  private readonly frameTimes:number[]=[];
  private readonly mainTimes:number[]=[];
  private readonly submitTimes:number[]=[];
  private readonly rebases:number[]=[];
  private readonly frameHistory: FrameSample[] = [];
  private readonly gpuHistory: {atMs: number; durationMs: number}[] = [];
  private readonly longTasks: {atMs: number; durationMs: number}[] = [];
  private historyIndex = 0;
  private readonly historyCapacity = 32_768;
  private lastInput: number | null = null;
  private gpuCount = 0;
  private readonly glTimer: WebGLFrameTimer | null;
  private lastGpuMs: number | null = null;
  private readonly gpuStart;
  private readonly gpuEnd;
  private readonly lifetime = new AbortController();
  private taskObserver: PerformanceObserver | null = null;
  private readonly shaderObserver;
  private shaderCompiles=0;
  private requests=0;
  private firstFrame:number|null=null;
  private total=0;
  private ready:number|null=null;
  constructor(private readonly scene:Scene, canvas:HTMLCanvasElement, private readonly record = false){
    const engine=scene.getEngine();
    this.sceneCounter=new SceneInstrumentation(scene);
    this.engineCounter=new EngineInstrumentation(engine);
    this.glTimer=!engine.isWebGPU?WebGLFrameTimer.create(canvas):null;
    this.gpuStart=this.glTimer?engine.onBeginFrameObservable.add(()=>this.glTimer?.begin()):null;
    this.gpuEnd=this.glTimer?engine.onEndFrameObservable.add(()=>{
      for(const value of this.glTimer?.end()??[]){
        this.lastGpuMs=value;
        if(this.record)this.gpuHistory.push({atMs:performance.now(),durationMs:value});
      }
    }):null;
    if(engine.isWebGPU&&engine.getCaps().timerQuery&&typeof engine.captureGPUFrameTime==='function'&&
      typeof engine.getGPUFrameTimeCounter==='function'){
      this.engineCounter.captureGPUFrameTime=true;
    }
    this.shaderObserver = engine.onBeforeShaderCompilationObservable.add(()=>this.shaderCompiles++);
    if (!record) return;
    this.engineCounter.captureShaderCompilationTime = true;
    const rememberInput = (event: Event) => {
      if (event.isTrusted && !document.hidden) this.lastInput ??= event.timeStamp;
    };
    for (const type of ['keydown', 'pointerdown', 'wheel']) {
      document.addEventListener(type, rememberInput, {capture: true, passive: true, signal: this.lifetime.signal});
    }
    if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
      this.taskObserver = new PerformanceObserver(list => {
        for (const task of list.getEntries()) {
          this.longTasks.push({atMs: task.startTime, durationMs: task.duration});
        }
        while (this.longTasks.length && this.longTasks[0]!.atMs < performance.now() - 120_000) {
          this.longTasks.shift();
        }
      });
      this.taskObserver.observe({type: 'longtask'});
    }
  }
  markReady(){this.ready=performance.now()}
  frame(interval:number,main:number,submit:number){
    this.firstFrame??=interval;this.total++;
    track(this.frameTimes,interval);track(this.mainTimes,main);track(this.submitTimes,submit);
    if (!this.record) return;
    const atMs = performance.now();
    this.frameHistory[this.historyIndex++ % this.historyCapacity] = {
      atMs, intervalMs: interval, updateMs: main, renderSubmitMs: submit,
      inputToSubmitMs: this.lastInput === null ? null : atMs - this.lastInput,
    };
    this.lastInput = null;
    if (this.engineCounter.captureGPUFrameTime) {
      const gpu = this.engineCounter.gpuFrameTimeCounter;
      if (gpu.count !== this.gpuCount) {
        this.gpuCount = gpu.count;
        if (gpu.current > 0) this.gpuHistory.push({atMs, durationMs: gpu.current / 1e6});
      }
    }
    // Each GPU query is logged once when its asynchronous result is observed.
    if (this.total % 240 === 0) {
      const keep = this.gpuHistory.findIndex(sample => sample.atMs >= atMs - 120_000);
      if (keep !== -1) this.gpuHistory.splice(0, keep);
    }
  }
  rebase(duration:number){track(this.rebases,duration)}
  request(){this.requests++}
  get publish(){return this.total%30===0}
  report() {
    const toMs = performance.now();
    const fromMs = Math.max(0, toMs - 120_000);
    const frames = this.frameHistory.filter(frame => frame.atMs >= fromMs).sort((a,b) => a.atMs - b.atMs);
    const gpu = this.gpuHistory.filter(sample => sample.atMs >= fromMs);
    const requests = recentScienceRequests(fromMs);
    const frameIntervals = frames.map(frame => frame.intervalMs);
    const gpuTimes = gpu.map(sample => sample.durationMs);
    return {
      recordingEnabled: this.record, fromMs, toMs, frames, gpu, requests,
      longTasks: this.taskObserver ? this.longTasks.filter(task => task.atMs >= fromMs) : null,
      longFrames: [50,100,250,500].map(ms => ({thresholdMs: ms, count: frameIntervals.filter(value => value > ms).length})),
      frameIntervalMs: [.5,.95,.99].map(q => percentile(frameIntervals,q)),
      gpuFrameMs: [.5,.95,.99].map(q => percentile(gpuTimes,q)),
      gpuTimingStatus: gpu.length ? 'ASYNC_SAMPLES' :
        this.glTimer || this.engineCounter.captureGPUFrameTime ? 'NO_VALID_SAMPLES' : 'UNAVAILABLE',
      gpuPasses: 'SHARED_SCENE_USE_CONTROLLED_AB',
      shaderCompileCpuTotalMs: this.record ? this.engineCounter.shaderCompilationTimeCounter.total : null,
      inputMeasurement: 'EVENT_TO_JS_RENDER_SUBMISSION',
    };
  }
  dispose() {
    this.lifetime.abort();
    this.taskObserver?.disconnect();
    const engine=this.scene.getEngine();
    engine.onBeforeShaderCompilationObservable.remove(this.shaderObserver);
    if(this.gpuStart)engine.onBeginFrameObservable.remove(this.gpuStart);
    if(this.gpuEnd)engine.onEndFrameObservable.remove(this.gpuEnd);
    this.glTimer?.dispose();
    this.engineCounter.captureGPUFrameTime = false;
    this.engineCounter.captureShaderCompilationTime = false;
    this.engineCounter.dispose();
    this.sceneCounter.dispose();
  }
  snapshot(terrain:{triangleCount:number;cacheSize:number;buildTimings:readonly number[]}){
    const perf=performance as Performance&{memory?:{usedJSHeapSize:number}};
    const transfer=performance.getEntriesByType('resource').reduce(
      (sum,entry)=>sum+((entry as PerformanceResourceTiming).transferSize||0),0,
    );
    const warm=this.total>30&&this.frameTimes.length<360?this.frameTimes.slice(30):this.frameTimes;
    return {
      firstFrameMs:this.firstFrame,frameP50Ms:percentile(warm,.5),frameP95Ms:percentile(warm,.95),
      frameP99Ms:percentile(warm,.99),
      mainP50Ms:percentile(this.mainTimes,.5),mainP95Ms:percentile(this.mainTimes,.95),
      renderSubmitP50Ms:percentile(this.submitTimes,.5),renderSubmitP95Ms:percentile(this.submitTimes,.95),
      hardwareScalingLevel:this.scene.getEngine().getHardwareScalingLevel(),
      gpuMs:this.engineCounter.captureGPUFrameTime&&this.engineCounter.gpuFrameTimeCounter.current>0?
        this.engineCounter.gpuFrameTimeCounter.current/1e6:this.lastGpuMs,
      drawCalls:this.sceneCounter.drawCallsCounter.current,
      activeMeshes:this.scene.getActiveMeshes().length,
      activeTriangles:this.scene.getActiveIndices()/3,
      terrainTriangles:terrain.triangleCount,terrainCache:terrain.cacheSize,
      tileBuildP95Ms:percentile(terrain.buildTimings,.95),
      rebaseP95Ms:percentile(this.rebases,.95),readyMs:this.ready,samples:this.total,
      shaderCompiles:this.shaderCompiles,materials:this.scene.materials.length,
      opticsRequests:this.requests,heapUsedMiB:perf.memory?perf.memory.usedJSHeapSize/1048576:null,
      transferMiB:transfer/1048576,
    };
  }
}
