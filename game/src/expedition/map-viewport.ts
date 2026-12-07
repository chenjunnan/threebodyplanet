import { wrapLongitudeDeg } from '../physics';
import type { Site } from '../player-motion';

const clamp=(value:number,min:number,max:number)=>Math.max(min,Math.min(max,value));
export type MapPoint=readonly [x:number,y:number];
const CENTER=[.5,.5] as const;

export class MapViewport {
  private span=360;
  private center:Site={latitude:0,longitude:0};
  private readonly degreesPerMeter:number;
  private readonly minimumSpan:number;
  constructor(radiusM:number){
    this.degreesPerMeter=180/(Math.PI*radiusM);
    this.minimumSpan=Math.min(360,80*this.degreesPerMeter);
  }
  get longitudeSpan(){return this.span}
  get latitudeSpan(){return this.span/2}
  get global(){return this.span===360}
  get atMaximumZoom(){return this.span===this.minimumSpan}
  get widthM(){return this.span*Math.cos(this.center.latitude*Math.PI/180)/this.degreesPerMeter}
  get key(){return `${this.span}/${this.center.latitude}/${this.center.longitude}`}
  point(site:Site):MapPoint{
    return [.5+wrapLongitudeDeg(site.longitude-this.center.longitude)/this.span,
      .5-(site.latitude-this.center.latitude)/this.latitudeSpan];
  }
  site([x,y]:MapPoint):Site{
    return {latitude:this.center.latitude+(.5-y)*this.latitudeSpan,
      longitude:wrapLongitudeDeg(this.center.longitude+(x-.5)*this.span)};
  }
  reset(){this.place(360,{latitude:0,longitude:0},CENTER)}
  focusLocal(site:Site){this.place(2400*this.degreesPerMeter,site,CENTER)}
  zoom(factor:number,anchor:MapPoint=CENTER){
    this.place(this.span*factor,this.site(anchor),anchor);
  }
  pan(site:Site,anchor:MapPoint){this.place(this.span,site,anchor)}
  private place(span:number,site:Site,[x,y]:MapPoint){
    this.span=clamp(span,this.minimumSpan,360);
    if(this.global){
      this.center={latitude:0,longitude:0};
      return;
    }
    const halfHeight=this.latitudeSpan/2;
    this.center={
      latitude:clamp(site.latitude-(.5-y)*this.latitudeSpan,-90+halfHeight,90-halfHeight),
      longitude:wrapLongitudeDeg(site.longitude-(x-.5)*this.span),
    };
  }
}
