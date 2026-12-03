import '@babylonjs/core/Engines/AbstractEngine/abstractEngine.timeQuery';
import '@babylonjs/core/Engines/Extensions/engine.query';
import { EngineInstrumentation } from '@babylonjs/core/Instrumentation/engineInstrumentation';
import { SceneInstrumentation } from '@babylonjs/core/Instrumentation/sceneInstrumentation';
import type { Scene } from '@babylonjs/core/scene';

function percentile(values:readonly number[],q:number){
  const ordered=[...values].sort((a,b)=>a-b);
  return ordered[Math.floor((ordered.length-1)*q)]??null;
}
function track(values:number[],sample:number){
  values.push(sample);if(values.length>360)values.shift();
}

export class PerformanceMonitor {
  private readonly sceneCounter;
  private readonly engineCounter;
  private readonly frameTimes:number[]=[];
  private readonly mainTimes:number[]=[];
  private readonly submitTimes:number[]=[];
  private readonly rebases:number[]=[];
  private shaderCompiles=0;
  private requests=0;
  private firstFrame:number|null=null;
  private total=0;
  private ready:number|null=null;
  constructor(private readonly scene:Scene){
    const engine=scene.getEngine();
    this.sceneCounter=new SceneInstrumentation(scene);
    this.engineCounter=new EngineInstrumentation(engine);
    if(engine.getCaps().timerQuery&&typeof engine.captureGPUFrameTime==='function'&&
      typeof engine.getGPUFrameTimeCounter==='function'){
      this.engineCounter.captureGPUFrameTime=true;
    }
    engine.onBeforeShaderCompilationObservable.add(()=>this.shaderCompiles++);
  }
  markReady(){this.ready=performance.now()}
  frame(interval:number,main:number,submit:number){
    this.firstFrame??=interval;this.total++;
    track(this.frameTimes,interval);track(this.mainTimes,main);track(this.submitTimes,submit);
  }
  rebase(duration:number){track(this.rebases,duration)}
  request(){this.requests++}
  get publish(){return this.total%30===0}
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
        this.engineCounter.gpuFrameTimeCounter.current/1e6:null,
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
