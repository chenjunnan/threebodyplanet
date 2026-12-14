import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';

import type { Scenario } from './api';
import {basinLevelAt} from './closed-water-basin';
import {
  cross, cubeTileAt, dot, ecefToLocal, floatingOriginRequired, geodeticUnit, localFrame, scale, sub,
  localToEcef, normalize, playerTileCover, regionalDepth, stitchTerrainEdge, terrainGridHeight, terrainHeight, tileKey, tileNormal, tileResolution,
  tileSurfacePoint, unitToGeodetic, type CubeTile,
  type LocalFrame, type Vec3,
} from './physics';
import type { SurfaceStyle } from './surface-material';
import { TerrainAppearance } from './terrain-appearance';
import {coastPolygon,OFFSHORE_WAVE_DEPTH_M,SHORE_DEPTH_M,shoreFaceWeight,shoreSlopeWeight} from './coast-contact';
import type { AssetManager } from './art/asset-manager';

export interface RenderLocation {
  latitudeDeg:number; longitudeDeg:number; elevationM:number;
  eastM:number; northM:number; groundY:number; surfaceM:number; rebased:boolean;
}
interface Chunk {
  mesh: Mesh; water: Mesh[]; origin: Vec3; tile:CubeTile; points:Float64Array; resolution: number; seam: string; used: number;
}
interface Selection {
  tile: CubeTile; key:string; resolution:number; distance:number;
  borders: (CubeTile|null)[]; seam:string;
}

const EMPTY_STYLE:SurfaceStyle = {
  liquidWater:0,ice:0,magma:0,temperatureK:null,temperatureQuality:'UNAVAILABLE',uncertain:true,
};

export class TerrainManager {
  private readonly appearance: TerrainAppearance;
  private retiring=false;
  private activeCount=0;
  private waterActive=false;
  private projectionRevision=0;
  private readonly chunks = new Map<string,Chunk>();
  private readonly replacements = new Map<string,Chunk>();
  private activeCover = new Map<string,Chunk>();
  private readonly rotation = new Quaternion();
  private frame: LocalFrame;
  private quality=1.5;
  private readonly level:number;
  private readonly width:number;
  private readonly basinCenter:Vec3|null;
  private readonly basinAngularRadius:number;
  private selection:Selection[]=[];
  private pending:Selection[]=[];
  private lastCenter='';
  private generation=0;
  private flightClearance=0;
  private readonly builds:number[]=[];
  private cachedElevation: {latitude:number;longitude:number; value:number}|null=null;

  constructor(private readonly scene:Scene,assets:AssetManager,private readonly scenario:Scenario,lat:number,lon:number,textures=true,normalDetail=true) {
    this.waterActive=scenario.water_surface_visible===true;
    this.level=Math.max(4,Math.min(17,Math.round(Math.log2(2*scenario.radius_m/3600))));
    this.width=2*scenario.radius_m/2**this.level;
    const basin=scenario.closed_water_basin;
    this.basinCenter=basin?geodeticUnit(basin.latitude_deg,basin.longitude_deg):null;
    this.basinAngularRadius=basin?(basin.half_cells+.5)*basin.spacing_deg*Math.SQRT2*Math.PI/180:0;
    this.frame=localFrame(lat,lon,scenario.radius_m,this.elevation(lat,lon));
    this.appearance=new TerrainAppearance(scene,assets,scenario.parameters.seed,scenario.environment_material_profile,textures,normalDetail);
    this.appearance.surface.geology(scenario.terrain_model.geology_profile?.indices.fracture??0);
    this.setSurfaceStyle(EMPTY_STYLE);
    this.setOrigin(lat,lon);
  }

  private height(normal:Vec3):number {
    return terrainHeight(normal,this.scenario.terrain_modes,this.scenario.terrain_model,
      this.scenario.parameters.relief_m,this.scenario.parameters.terrain_shape_exponent);
  }

  elevation(latitude:number,longitude:number):number {
    const previous=this.cachedElevation;
    if(previous?.latitude===latitude&&previous.longitude===longitude)return previous.value;
    const value=this.height(geodeticUnit(latitude,longitude));
    this.cachedElevation={latitude,longitude,value};
    return value;
  }

  private renderedHeight(normal:Vec3):number|null{
    for(let level=this.level+4;level>=Math.max(0,this.level-8);level--){
      const chunk=this.activeCover.get(tileKey(cubeTileAt(normal,level)));
      if(!chunk)continue;
      const height=terrainGridHeight(normal,chunk.tile,chunk.resolution,chunk.points,this.scenario.radius_m);
      if(height!==null)return height;
    }
    return null;
  }

  groundAt(eastM:number,northM:number):number {
    const radius=this.scenario.radius_m;
    const verticalHit=(y:number)=>{
      const normal=normalize(localToEcef(this.frame,eastM,y,northM));
      return ecefToLocal(this.frame,scale(normal,radius+this.supportNormal(normal)))[1];
    };
    return verticalHit(verticalHit(0));
  }

  private supportNormal(normal:Vec3):number{
    const ground=this.renderedHeight(normal)??this.height(normal);
    if(!this.scenario.closed_water_basin){
      return this.waterActive?Math.max(ground,this.scenario.sea_level_m+.025):ground;
    }
    const point=unitToGeodetic(normal);
    const water=this.waterLevelAt(point.latitudeDeg,point.longitudeDeg);
    return water===null?ground:Math.max(ground,water+.025);
  }

  waterLevelAt(latitude:number,longitude:number){
    return basinLevelAt(this.scenario.closed_water_basin,latitude,longitude)??
      (this.waterActive?this.scenario.sea_level_m:null);
  }

  hasCover(latitude:number,longitude:number):boolean {
    const normal=geodeticUnit(latitude,longitude);
    for(let level=this.level+4;level>=Math.max(0,this.level-8);level--){
      if(this.activeCover.has(tileKey(cubeTileAt(normal,level))))return true;
    }
    return false;
  }

  support(latitude:number,longitude:number):number{
    return this.supportNormal(geodeticUnit(latitude,longitude));
  }

  project(latitude:number,longitude:number,height?:number):Vec3{
    const normal=geodeticUnit(latitude,longitude);
    return ecefToLocal(this.frame,scale(normal,this.scenario.radius_m+(height??this.supportNormal(normal))));
  }

  locate(latitudeDeg:number,longitudeDeg:number):RenderLocation {
    const elevationM=this.elevation(latitudeDeg,longitudeDeg);
    const surfaceM=this.support(latitudeDeg,longitudeDeg);
    let [eastM,groundY,northM]=this.project(latitudeDeg,longitudeDeg,surfaceM);
    const rebased=floatingOriginRequired(eastM,northM);
    if(rebased){
      this.setOrigin(latitudeDeg,longitudeDeg);
      [eastM,groundY,northM]=this.project(latitudeDeg,longitudeDeg,surfaceM);
    }
    return {latitudeDeg,longitudeDeg,elevationM,eastM,northM,groundY,surfaceM,rebased};
  }

  setOrigin(latitude:number,longitude:number) {
    this.projectionRevision++;
    this.frame=localFrame(latitude,longitude,this.scenario.radius_m,this.elevation(latitude,longitude));
    this.appearance.frame(this.frame);
    const {east,up,north}=this.frame;
    const axis=(i:number)=>new Vector3(east[i],up[i],north[i]);
    const matrix=Matrix.Identity();
    Matrix.FromXYZAxesToRef(axis(0),axis(2),axis(1),matrix);
    Quaternion.FromRotationMatrixToRef(matrix,this.rotation);
    for(const chunk of [...this.chunks.values(),...this.replacements.values()])this.position(chunk);
    this.lastCenter='';
    this.update(latitude,longitude);
  }

  setQuality(quality:number) {
    if(quality===this.quality)return;
    this.quality=quality;
    this.lastCenter='';
    this.appearance.setQuality(quality);
    for(const item of [...this.chunks.values(),...this.replacements.values()])item.mesh.material=this.appearance.ground;
  }

  update(latitude:number,longitude:number,camera?:Vec3,clearance=this.flightClearance) {
    this.flightClearance=clearance;
    const extent=regionalDepth(clearance,this.scenario.radius_m,this.width);
    const direction=geodeticUnit(latitude,longitude);
    const view=camera?normalize(localToEcef(this.frame,...camera)):direction;
    // Sub-cell hysteresis keeps geometry stable while the camera walks or orbits.
    const center=tileKey(cubeTileAt(direction,this.level+4))+'/'+extent;
    if(center!==this.lastCenter){
      this.generation++;
      for(const chunk of this.replacements.values())this.release(chunk);
      this.replacements.clear();
      this.retiring=true;
      this.lastCenter=center;
      const focus=cubeTileAt(direction,this.level+4);
      const cover=playerTileCover(tileNormal(focus,.5,.5),this.level,extent);
      const byKey=new Map(cover.map(tile=>[tileKey(tile),tile]));
      const borderProbe=[[-.001,.5],[1.001,.5],[.5,-.001],[.5,1.001]] as const;
      this.selection=cover.map(tile=>{
        const key=tileKey(tile);
        const distance=Math.hypot(...sub(view,tileNormal(tile,.5,.5)))*this.scenario.radius_m;
        const width=this.width*2**(this.level-tile.level);
        const baseResolution=tile.level<this.level?8:tileResolution(distance,width);
        const resolution=this.quality<1&&baseResolution===32?64:baseResolution;
        const cached=this.chunks.get(key);
        if(cached)cached.used=this.generation;
        const borders=borderProbe.map(([u,v])=>{
          const point=tileNormal(tile,u,v);
          for(let level=tile.level-1;level>=Math.max(0,this.level-extent);level--){
            const neighbour=byKey.get(tileKey(cubeTileAt(point,level)));
            if(neighbour)return neighbour;
          }
          return null;
        });
        const seam=borders.map(neighbour=>neighbour?tileKey(neighbour):'').join('|');
        return {tile,key,resolution,distance,borders,seam};
      }).sort((a,b)=>a.distance-b.distance);
      this.pending=this.selection.filter(tile=>{
        const cached=this.chunks.get(tile.key);
        return cached?.resolution!==tile.resolution||cached.seam!==tile.seam;
      });
    }
    const started=performance.now();
    let count=0;
    while(this.pending.length&&count<5&&(count===0||performance.now()-started<3)){
      const target=this.pending.shift()!;
      const chunk=this.build(target);
      this.enable(chunk,false);
      this.replacements.set(target.key,chunk);
      count++;
    }
    if(count){
      this.builds.push(performance.now()-started);
      if(this.builds.length>240)this.builds.shift();
    }
    if(!this.pending.length&&this.retiring){
      this.retiring=false;
      for(const item of this.activeCover.values())this.enable(item,false);
      for(const [key,chunk] of this.replacements){
        const old=this.chunks.get(key);
        if(old)this.release(old);
        this.chunks.set(key,chunk);
      }
      this.replacements.clear();
      this.activeCover=new Map(this.selection.map(({key})=>[key,this.chunks.get(key)!]));
      for(const item of this.activeCover.values())this.enable(item,true);
      this.projectionRevision++;
      this.activeCount=this.activeCover.size;
      const max=this.selection.length+48;
      const spare=[...this.chunks].filter(([,item])=>!item.mesh.isEnabled()).sort((a,b)=>a[1].used-b[1].used);
      for(const [key,item] of spare){
        if(this.chunks.size<=max)break;
        this.release(item);
        this.chunks.delete(key);
      }
    }
  }

  async prepare(latitude:number,longitude:number){
    while(this.pending.length){
      await new Promise<void>(resolve=>setTimeout(resolve,0));
      this.update(latitude,longitude);
    }
  }

  setSurfaceStyle(style:SurfaceStyle) {
    this.appearance.update(style);
    if(style.uncertain)return;
    const hasSurface=this.scenario.has_surface_water||this.scenario.water_surface_visible;
    const enabled=!!hasSurface&&style.liquidWater+style.ice>.05;
    if(enabled===this.waterActive)return;
    this.waterActive=enabled;
    this.projectionRevision++;
    for(const chunk of this.chunks.values())for(const water of chunk.water)water.setEnabled(chunk.mesh.isEnabled()&&(enabled||water.metadata?.closedBasin===true));
  }
  setSurfaceDynamics(...args:Parameters<TerrainAppearance['setSurfaceDynamics']>){this.appearance.setSurfaceDynamics(...args)}
  tickMaterials(...args:Parameters<TerrainAppearance['tick']>){this.appearance.tick(...args)}
  set cloudShadow(source:TerrainAppearance['cloudShadow']){this.appearance.cloudShadow=source;}
  setOceanEffects(geometry:boolean,reflection:boolean){
    this.appearance.setOceanEffects(geometry,reflection);
  }
  get waterDiagnostics(){return {enabled:this.waterActive,
    geometryBands:this.appearance.waves.geometry&&this.appearance.waves.liquid?2:0,
    reflection:this.appearance.waves.reflection,
    normalBands:this.appearance.waves.bandCount,spectrum:this.appearance.waveField.diagnostics,shoreDepthM:SHORE_DEPTH_M,meanSeaLevelM:this.scenario.sea_level_m,closedBasin:this.scenario.closed_water_basin?.source_sha256};}
  private enable(chunk:Chunk,on:boolean){chunk.mesh.setEnabled(on);for(const water of chunk.water)water.setEnabled(on&&(this.waterActive||water.metadata?.closedBasin===true))}
  private release(chunk:Chunk){chunk.mesh.dispose(false,false);for(const water of chunk.water)water.dispose(false,false)}

  get meshCount(){return this.activeCount}
  get renderFrame(){return this.frame}
  get renderOrigin(){return this.frame.originEcef}
  get projectionVersion(){return this.projectionRevision}
  get rockMaterial(){return this.appearance.ground}
  get surfaceStats(){return this.appearance.surface.stats()}
  get flooded(){return this.waterActive}
  setHaze(density:number){this.appearance.surface.atmosphere(density)}
  get tileKeys(){return [...this.chunks].filter(([,x])=>x.mesh.isEnabled()).map(([key])=>key)}
  get pendingCount(){return this.pending.length}
  get cacheSize(){return this.chunks.size}
  get buildTimings(){return this.builds}
  get triangleCount(){
    let count=0;
    for(const item of this.chunks.values())if(item.mesh.isEnabled())count+=(item.mesh.getTotalIndices()+item.water.reduce((sum,water)=>sum+water.getTotalIndices(),0))/3;
    return count;
  }

  dispose(){
    for(const chunk of this.chunks.values())this.release(chunk);
    this.chunks.clear();
    for(const chunk of this.replacements.values())this.release(chunk);
    this.replacements.clear();this.activeCover.clear();
    this.pending=[];
    this.appearance.dispose();
  }

  private position(chunk:Chunk){
    chunk.mesh.position.set(...ecefToLocal(this.frame,chunk.origin));
    chunk.mesh.rotationQuaternion!.copyFrom(this.rotation);
    for(const water of chunk.water){
      water.position.copyFrom(chunk.mesh.position);
      water.rotationQuaternion!.copyFrom(this.rotation);
    }
  }

  private build({tile,key,resolution,borders,seam}:Selection):Chunk {
    const positions:number[]=[], colors:number[]=[], uv:number[]=[], indices:number[]=[];
    const elevations:number[]=[],normals:number[]=[],shoreWeights:number[]=[];
    const r=this.scenario.radius_m, origin=scale(tileNormal(tile,.5,.5),r);
    const point=(normal:Vec3)=>scale(normal,r+this.height(normal));
    const stride=resolution+1;
    const points=new Float64Array(stride*stride*3);
    const tileWidth=2*r/2**tile.level;
    const push=(ecef:Vec3,u:number,v:number)=>{
      const [x,y,z]=sub(ecef,origin);
      points.set(ecef,positions.length);
      positions.push(x,z,y);
      elevations.push(Math.hypot(...ecef)-r);
      uv.push((tile.column+u)*tileWidth/90,(tile.row+v)*tileWidth/90);
    };
    for(let y=0;y<=resolution;y++)for(let x=0;x<=resolution;x++){
      const u=x/resolution,v=y/resolution;
      const radial=tileNormal(tile,u,v);
      const side=x===0?borders[0]:x===resolution?borders[1]:null;
      const top=y===0?borders[2]:y===resolution?borders[3]:null;
      const neighbour=side&&top?(side.level<=top.level?side:top):side??top;
      push(neighbour?stitchTerrainEdge(radial,neighbour,point):
        tileSurfacePoint(tile,x,y,resolution,point),u,v);
      const east=normalize(cross(Math.abs(radial[2])>.98?[1,0,0]:[0,0,1],radial));
      const north=cross(radial,east);
      // The slope of the shared height function provides identical normals for shared
      // vertices across tile faces and resolution changes, including pinned edges.
      const step=28/r;
      const offset=(axis:Vec3,multiple:number)=>normalize(radial.map((value,j)=>
        value+axis[j]!*step*multiple) as Vec3);
      const dx=(this.height(offset(east,1))-this.height(offset(east,-1)))/56;
      const dy=(this.height(offset(north,1))-this.height(offset(north,-1)))/56;
      shoreWeights.push(shoreSlopeWeight(Math.hypot(dx,dy)));
      const [nx,ny,nz]=normalize(radial.map((value,j)=>value-east[j]!*dx-north[j]!*dy) as Vec3);
      normals.push(nx,nz,ny);
    }
    for(let y=0;y<resolution;y++)for(let x=0;x<resolution;x++){
      const a=y*stride+x;
      indices.push(a,a+stride,a+1,a+1,a+stride,a+stride+1);
    }
    const normal=tileNormal(tile,.5,.5);
    const swapped:Vec3=[normal[0],normal[2],normal[1]];
    const [a,b,c]=indices as [number,number,number];
    const vertex=(index:number)=>positions.slice(index*3,index*3+3) as Vec3;
    if(dot(swapped,cross(sub(vertex(c),vertex(a)),sub(vertex(b),vertex(a))))<0){
      for(let i=0;i<indices.length;i+=3)[indices[i+1],indices[i+2]]=[indices[i+2]!,indices[i+1]!];
    }
    for(let i=0;i<elevations.length;i++){
      const h=elevations[i]!, steep=1-Math.abs(dot(swapped,[normals[3*i]!,normals[3*i+1]!,normals[3*i+2]!]));
      const sand=Math.max(0,Math.min(1,(.14-steep)*8))*Math.max(0,1-Math.abs(h)/4000);
      const mountain=Math.max(0,Math.min(1,h/this.scenario.parameters.relief_m));
      colors.push(.72+sand*.21+mountain*.07,.73+sand*.13+mountain*.12,
        .77-sand*.12+mountain*.15,1);
    }
    const spacing=tileWidth/resolution;
    const water=this.scenario.has_surface_water||this.scenario.water_surface_visible
      ?this.buildWater(key,origin,positions,elevations,shoreWeights,indices,spacing,swapped,
        this.scenario.sea_level_m):[];
    const basin=this.scenario.closed_water_basin;
    if(basin&&this.basinCenter&&dot(normal,this.basinCenter)>=
      Math.cos(Math.min(Math.PI,this.basinAngularRadius+2*tileWidth/r))){
      const levels=elevations.map((_,i)=>{
        const geo=unitToGeodetic(normalize([points[i*3]!,points[i*3+1]!,points[i*3+2]!]));
        return basinLevelAt(basin,geo.latitudeDeg,geo.longitudeDeg);
      });
      const surfaces=new Set([basin.level_m]);
      if(basin.model==='p2310_paired_water_basin_v2'&&basin.receiver)surfaces.add(basin.receiver.level_m);
      for(const level of surfaces){
        if(!levels.includes(level))continue;
        water.push(...this.buildWater(key+'-basin-'+level,origin,positions,
          elevations,shoreWeights,indices,spacing,swapped,level,levels.map(h=>h===level)));
      }
    }
    const edges=[
      Array.from({length:stride},(_,i)=>i),
      Array.from({length:stride},(_,i)=>i*stride+resolution),
      Array.from({length:stride},(_,i)=>resolution*stride+resolution-i),
      Array.from({length:stride},(_,i)=>(resolution-i)*stride),
    ];
    // Cover residual corner gaps where more than two LOD boundaries meet.
    const depth=tileWidth*.014;
    for(const edge of edges){
      const first=positions.length/3;
      edge.forEach((i,n)=>{
        for(let j=0;j<3;j++)positions.push(positions[3*i+j]!-swapped[j]!*depth);
        normals.push(...normals.slice(3*i,3*i+3));
        colors.push(...colors.slice(4*i,4*i+4));
        uv.push(...uv.slice(2*i,2*i+2));
        if(n){const a=edge[n-1]!,b=first+n-1;indices.push(a,b,i,i,b,b+1)}
      });
    }
    const mesh=new Mesh('terrain-'+key,this.scene);
    const data=new VertexData();
    data.positions=positions;data.indices=indices;data.normals=normals;data.colors=colors;data.uvs=uv;
    data.applyToMesh(mesh);
    mesh.material=this.appearance.ground;mesh.receiveShadows=true;
    mesh.rotationQuaternion=new Quaternion();
    mesh.metadata={cubeSphereTile:key,lodLevel:tile.level,parameterizedTerrain:true};
    mesh.isPickable=false;
    const chunk={mesh,water,origin,tile,points,resolution,seam,used:this.generation};
    this.position(chunk);
    return chunk;
  }

  private buildWater(key:string,origin:Vec3,ground:number[],heights:number[],shoreWeights:number[],
    triangles:number[],spacing:number,up:Vec3,sea:number,membership?:boolean[]):Mesh[]{
    if(!heights.some((h,i)=>h<sea&&membership?.[i]!==false))return [];
    const marks=heights.map((height,i)=>{
      const earth:Vec3=[ground[i*3]!+origin[0],ground[i*3+2]!+origin[1],ground[i*3+1]!+origin[2]];
      const level=scale(earth,(this.scenario.radius_m+sea+.025)/Math.hypot(...earth));
      const [x,y,z]=sub(level,origin);
      return {xyz:[x,z,y] as Vec3,depth:membership?.[i]===false?Math.min(-spacing,sea-height):sea-height,shore:shoreWeights[i]!};
    });
    const geometry=()=>({positions:[] as number[],indices:[] as number[],depths:[] as number[]});
    const offshore=geometry(),coast=geometry();
    const add=(target:ReturnType<typeof geometry>,polygon:ReturnType<typeof coastPolygon>)=>{
      if(polygon.length<3)return;
      const start=target.positions.length/3;
      for(const point of polygon){
        target.positions.push(...point.xyz);
        target.depths.push(point.depth,spacing,point.shore);
      }
      for(let i=1;i<polygon.length-1;i++)target.indices.push(start,start+i,start+i+1);
    };
    const groundVertex=(index:number)=>ground.slice(index*3,index*3+3) as Vec3;
    for(let i=0;i<triangles.length;i+=3){
      const ia=triangles[i]!,ib=triangles[i+1]!,ic=triangles[i+2]!;
      const a=marks[ia]!,b=marks[ib]!,c=marks[ic]!;
      const min=Math.min(a.depth,b.depth,c.depth),max=Math.max(a.depth,b.depth,c.depth);
      if(max<=0)continue;
      let points=[a,b,c];
      if(min<OFFSHORE_WAVE_DEPTH_M){
        // Also check the rendered triangle. A low-resolution chord can span a
        // steep submerged wall even when one of its vertex slopes is gentle.
        const limit=shoreFaceWeight(groundVertex(ia),groundVertex(ib),groundVertex(ic),up);
        points=points.map(point=>({...point,shore:Math.min(point.shore,limit)}));
      }
      const wet=min>=0?points:coastPolygon(points);
      if(min>=SHORE_DEPTH_M||!points.some(point=>point.shore>0))add(offshore,wet);
      else if(max>SHORE_DEPTH_M){
        add(offshore,coastPolygon(wet,SHORE_DEPTH_M));
        add(coast,coastPolygon(wet,SHORE_DEPTH_M,false));
      }else add(coast,wet);
    }
    const meshes:Mesh[]=[];
    for(const [data,shore] of [[offshore,false],[coast,true]] as const){
      if(!data.indices.length)continue;
      const mesh=new Mesh((shore?'sea-shore-':'sea-')+key,this.scene);
      const normals:number[]=[];
      VertexData.ComputeNormals(data.positions,data.indices,normals);
      const vertices=new VertexData();
      vertices.positions=data.positions;vertices.indices=data.indices;vertices.normals=normals;
      vertices.applyToMesh(mesh);
      mesh.setVerticesData('oceanDepthSpacing',data.depths,false,3);
      mesh.material=shore?this.appearance.shore:this.appearance.water;
      mesh.rotationQuaternion=new Quaternion();mesh.isPickable=false;
      mesh.metadata={closedBasin:!!membership};
      mesh.setEnabled(this.waterActive||!!membership);meshes.push(mesh);
    }
    return meshes;
  }

}
