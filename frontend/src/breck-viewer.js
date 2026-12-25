import { createElement } from "react";
import { createRoot } from "react-dom/client";
import {
  Cartesian3, Color, CustomHeightmapTerrainProvider, GeographicTilingScheme,
  HeadingPitchRange, Math as CMath, Matrix4, Rectangle, SingleTileImageryProvider, Viewer,
} from "cesium";
import "cesium/Build/Cesium/Widgets/widgets.css";
import WindOverlay from "@/components/WindOverlay";
import { createDefaultWindVisualizationSettings } from "@/lib/wind-visualization-settings";
import { renderWindSpeedRaster } from "@/lib/wind-speed-raster";
import { prepare, checkRun } from "./breck-grid.js";

const search=new URLSearchParams(location.search);
const momentum=search.get("solver")==="momentum";
const solver=momentum?"momentum":"mass_conservation";
const label=momentum?"Momentum":"Mass";
const prefix=momentum?"momentum/":"";
const url="https://raw.githubusercontent.com/Austfi/mountain_windninja/breck-wind-data/"+prefix+"latest.json";
const $=id=>document.getElementById(id);
const root=createRoot($('overlay'));
const zone=options=>new Intl.DateTimeFormat('en-US',{timeZone:'America/Denver',...options});
const time=zone({month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
const short=zone({hour:'numeric'});
const mt=iso=>time.format(Date.parse(iso));
const frame=$('viewer');
let run,grid,settings,viewer,baseCount,selected=0,motion=true,inFlight=false,failed=false;
let switchId=0, lastFailed=false, metadataURL;

function fail(message){
  if(failed)return;
  failed=true;
  clearTimeout(window.breckTimeout);
  window.breckFail(message);
  if(viewer&&!viewer.isDestroyed())viewer.useDefaultRenderLoop=false;
}
function status(){
  if(!run||failed)return;
  const now=Date.now();
  const state=Date.parse(run.generated_at)>now+300000?'Check time'
    :now>Date.parse(run.hours.at(-1).valid_time)?'Expired'
    :now-Date.parse(run.cycle)>14400000?'Stale':lastFailed?'Offline':'Current';
  $('state').textContent=state;
  $('state').classList.toggle('warn',state!=='Current');
  const warnings=[];
  if(run.vegetation!=='landfire_2025')warnings.push('Showing an earlier mass run that predates the LANDFIRE upgrade.');
  if(state==='Check time')warnings.push('The forecast is ahead of the device clock.');
  if(state==='Expired')warnings.push('This run has ended. Showing the last available forecast.');
  if(state==='Stale')warnings.push('The HRRR cycle is over four hours old.');
  if(lastFailed)warnings.push('The most recent refresh failed. Showing the last complete run.');
  $('warning').textContent=warnings.join(' ');
  $('warning').hidden=!warnings.length;
}

function terrain(g){
  const scheme=new GeographicTilingScheme();
  const size=33;
  return new CustomHeightmapTerrainProvider({
    tilingScheme:scheme,width:size,height:size,credit:'USGS 3DEP',
    callback(x,y,level){
      const tile=scheme.tileXYToNativeRectangle(x,y,level);
      const result=new Float32Array(size*size);
      for(let row=0;row<size;row++){
        const lat=CMath.lerp(tile.north,tile.south,row/(size-1));
        for(let col=0;col<size;col++){
          const lon=CMath.lerp(tile.west,tile.east,col/(size-1));
          result[row*size+col]=g.elevationAt(lon,lat);
        }
      }
      return result;
    },
  });
}
function rectangle(g){
  const {west,south,east,north}=g.bounds;
  return Rectangle.fromDegrees(west,south,east,north);
}
function reset(){
  const target=Cartesian3.fromDegrees(grid.lon,grid.lat,grid.centerZ);
  const aspect=frame.clientWidth/frame.clientHeight;
  const range=10750*Math.max(1,Math.min(2.3,aspect));
  viewer.camera.lookAt(target,new HeadingPitchRange(0,CMath.toRadians(-79),range));
  viewer.camera.lookAtTransform(Matrix4.IDENTITY);
}
// Use the same GNIS summits and resort landmarks as the point forecast.
// Project the labels on the ground as the camera moves, keeping the top view legible.
function addLandmarks(){
  const refs=[
    ['Peak 8',-106.1024771,39.4726985],
    ['Peak 6',-106.1113257,39.4938263],
    ['Peak 10',-106.1028199,39.4431594],
    ['Vista Haus',-106.0843,39.4711,true],
    ['Peak 7',-106.1052325,39.4784363],
    ['Peak 9',-106.1049962,39.4515211],
    ['Horseshoe Bowl',-106.0915,39.4753,true]
  ].map(([name,lon,lat,right])=>{
    const el=document.createElement('span');
    el.className='mountain-label'+(right?' east':'');
    el.textContent=name;
    el.hidden=true;
    frame.appendChild(el);
    return {el,point:Cartesian3.fromDegrees(lon,lat,grid.elevationAt(lon,lat)+2),right};
  });
  let previous='';
  viewer.scene.postRender.addEventListener(()=>{
    const w=frame.clientWidth,h=frame.clientHeight;
    const stamp=viewer.camera.viewMatrix.toString()+'/'+w+'/'+h;
    if(stamp===previous)return;
    previous=stamp;
    const boxes=[];
    for(const {el,point,right} of refs){
      const pos=viewer.scene.cartesianToCanvasCoordinates(point);
      if(!pos){el.hidden=true;continue;}
      const x=Math.round(pos.x),y=Math.round(pos.y),width=el.textContent.length*6.8+12;
      const a=right?x-3:x-width-9,b=right?x+width+9:x+3;
      el.hidden=a<4||b>w-4||y<15||y>h-35||(y<70&&b>w-138)||
        boxes.some(([left,end,py])=>a<end+3&&b>left-3&&Math.abs(y-py)<19);
      if(!el.hidden){
        boxes.push([a,b,y]);
        el.style.left=x+'px';el.style.top=y+'px';
      }
    }
  });
}
function setup(){
  viewer=new Viewer(frame,{
    terrainProvider:terrain(grid),baseLayer:false,timeline:false,animation:false,homeButton:false,
    sceneModePicker:false,baseLayerPicker:false,geocoder:false,navigationHelpButton:false,
    fullscreenButton:false,infoBox:false,selectionIndicator:false,scene3DOnly:true,
    skyBox:false,skyAtmosphere:false,showRenderLoopErrors:false,requestRenderMode:false,
  });
  viewer.scene.backgroundColor=Color.fromCssColorString('#0b202b');
  const globe=viewer.scene.globe;
  globe.showGroundAtmosphere=false;
  globe.depthTestAgainstTerrain=true;
  globe.cartographicLimitRectangle=rectangle(grid);
  globe.baseColor=Color.fromCssColorString('#445964');
  globe.maximumScreenSpaceError=1.6;
  viewer.scene.screenSpaceCameraController.maximumZoomDistance=48000;
  reset();
  addLandmarks();
  baseCount=viewer.scene.primitives.length;
  viewer.scene.renderError.addEventListener((_,error)=>{
    console.warn('Cesium render:',error);
    fail('This device could not draw the 3D wind layer. Try the same forecast in 2D.');
  });
  viewer.canvas.addEventListener('webglcontextlost',()=>fail('The 3D graphics context was lost. Reopen the page or switch to the 2D map.'));
  let stable=0;
  viewer.scene.postRender.addEventListener(()=>{
    if(failed)return;
    const count=viewer.scene.primitives.length-baseCount;
    frame.dataset.particles=String(count);
    frame.dataset.terrain=globe.tilesLoaded?'ready':'busy';
    if(count>=4&&viewer.imageryLayers.length&&++stable>=2&&frame.dataset.ready!=='true'){
      frame.dataset.ready='true';
      clearTimeout(window.breckTimeout);
      $('loading').hidden=true;
      $('fallback').hidden=true;
      $('reset').hidden=false;
      $('controls').hidden=false;
    }
  });
  $('reset').onclick=reset;
  $('motion').onclick=()=>{
    motion=!motion;
    $('motion').setAttribute('aria-pressed',String(motion));
    $('motion').textContent=motion?'Pause':'Play';
    drawParticles();
  };
}

// Use the application's color mapping, fixed across all six hours. Composite
// it with hillshade before draping so the particles alone own scene primitives.
async function imagery(g,i){
  const {width:w,height:h,elevation:z}=g;
  const wash=renderWindSpeedRaster({...g.fields[i].raster,speed_min:0,speed_max:50*.44704},1);
  const ctx=wash.getContext('2d'),pixels=ctx.getImageData(0,0,w,h);
  const value=(x,y)=>z[Math.min(h-1,Math.max(0,y))*w+Math.min(w-1,Math.max(0,x))];
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const dx=(value(x+1,y)-value(x-1,y))/80,dy=(value(x,y+1)-value(x,y-1))/80;
    const relief=.57+.42*(.5*dx+.5*dy+.707)/Math.hypot(dx,dy,1);
    const idx=4*(y*w+x);
    for(let k=0;k<3;k++)pixels.data[idx+k]=relief*(20+pixels.data[idx+k]*.85);
    pixels.data[idx+3]=255;
  }
  ctx.putImageData(pixels,0,0);
  return SingleTileImageryProvider.fromUrl(wash.toDataURL('image/png'),{rectangle:rectangle(g)});
}
function drawParticles(){
  const windData=grid.fields[selected].particles;
  root.render(createElement(WindOverlay,{
    viewer,windData,settings,visible:motion,particleHeight:run.height_m,
  }));
}
function display(i,provider){
  selected=i;
  viewer.imageryLayers.removeAll();
  viewer.imageryLayers.addImageryProvider(provider);
  const h=run.hours[i];
  $('valid').textContent=mt(h.valid_time);
  // Keep the selected hour when it exists in the other complete model run.
  for(const id of ['mass','momentum']){
    const link=new URL(location.href);
    link.searchParams.set('solver',id);
    link.searchParams.set('valid',h.valid_time);
    $(id).href=link.href;
  }
  $('lead').textContent='HRRR +'+h.lead+' h';
  Array.from($('times').children).forEach((b,j)=>b.setAttribute('aria-pressed',String(i===j)));
  drawParticles();
}
async function changeStep(i){
  const ticket=++switchId;
  try{
    const source=await imagery(grid,i);
    if(ticket===switchId&&!failed)display(i,source);
  }catch{fail('Could not render this forecast hour.');}
}
async function mount(next){
  const g=prepare(next,solver);
  const future=next.hours.findIndex(h=>Date.parse(h.valid_time)>=Date.now());
  const requested=run?run.hours[selected].valid_time:search.get('valid');
  const same=next.hours.findIndex(h=>h.valid_time===requested);
  const i=same!==-1?same:future===-1?next.hours.length-1:future;
  const provider=await imagery(g,i);
  if(failed)return;
  ++switchId;
  const replace=viewer&&(run.x0!==next.x0||run.y0!==next.y0||run.elevation.some((z,k)=>z!==next.elevation[k]));
  // The GPU overlay caches the center height by bounds. A DEM change needs
  // a fresh viewer even if the nominal geographical extents are unchanged.
  if(replace){location.reload();return;}
  run=next;grid=g;
  settings={...createDefaultWindVisualizationSettings().particles,visualLiftM:g.lift,
    particleAmount:matchMedia('(max-width: 640px)').matches?5:7,
    trailWidthMin:2,trailWidthMax:4,trailLengthMin:1,trailLengthMax:2};
  if(!viewer)setup();
  $('times').replaceChildren(...run.hours.map((h,j)=>{
    const b=document.createElement('button');
    b.textContent=short.format(Date.parse(h.valid_time));
    b.title=mt(h.valid_time);
    b.onclick=()=>changeStep(j);
    return b;
  }));
  $('surface').textContent=run.vegetation==='landfire_2025'
    ?'LANDFIRE 2025 supplies 30 m canopy cover, height and fuel types. Seasonal snow burial is not included.'
    :'Earlier surface inputs apply to this run. See the run metadata for details.';
  $('physics').textContent=momentum
    ?'Momentum uses an HRRR-averaged inlet. Where 10 m is below the first resolved layer, the model uses a local profile above vegetation. Otherwise it samples above terrain.'
    :'Mass conservation uses spatial HRRR winds and reports wind 10 m above the modeled vegetation or other surface elements.';
  $('version').textContent=label+' · '+(run.windninja_version?'WindNinja '+run.windninja_version+' · ':'')+'HRRR '+run.cycle.slice(11,13)+'Z · Initialized '+mt(run.cycle)+' · Generated '+mt(run.generated_at);
  const link=$('provenance');
  link.hidden=true;
  // Keep the metadata attached to the run that is actually displayed.
  if(metadataURL)URL.revokeObjectURL(metadataURL);
  const nextMeta=new URL('files/provenance.json',url);
  nextMeta.searchParams.set('t',String(Math.floor(Date.now()/300000)));
  forecastJSON(nextMeta,meta=>{
    if(!meta||meta.solver!==solver||meta.generated_at!==next.generated_at||
       meta.cycle!==next.cycle||meta.vegetation!==next.vegetation||
       !Array.isArray(meta.hours)||meta.hours.length!==next.hours.length||
       meta.hours.some((h,j)=>h.valid_time!==next.hours[j].valid_time))throw Error('Unmatched metadata');
    return meta;
  }).then(meta=>{
    if(run!==next)return;
    if(momentum){
      const audited=meta.ground_model==='breck-wall-v1'&&meta.hours.every(h=>
        Array.isArray(h.ground_wall)&&h.ground_wall.some(w=>w.method==='breck-wall-v1'&&w.faces>0));
      if(audited)$('physics').textContent+=' A custom OpenFOAM wall function applies local roughness to each ground face.';
      else if(meta.ground_model==='native-mean')$('physics').textContent+=' This run uses the native domain-mean ground roughness.';
    }
    metadataURL=URL.createObjectURL(new Blob([JSON.stringify(meta,null,2)],{type:'application/json'}));
    link.href=metadataURL;
    link.download='breckenridge-'+label.toLowerCase()+'-'+run.cycle.slice(0,13).replaceAll('-','')+'Z.json';
    link.hidden=false;
  }).catch(()=>{});
  display(i,provider);
}
// Both URLs read the same published branch. Keep failed requests within a
// short time budget and use an independent GitHub endpoint on transient errors.
async function forecastJSON(source,validate){
  const raw=new URL(source,location.href);
  const route='https://api.github.com/repos/Austfi/mountain_windninja/contents/';
  const attempts=[raw];
  if(raw.hostname==='raw.githubusercontent.com'){
    const path=raw.pathname.split('/breck-wind-data/')[1];
    if(path===prefix+'latest.json'||path===prefix+'files/provenance.json'){
      const api=new URL(path,route);
      api.searchParams.set('ref','breck-wind-data');
      const retry=new URL(raw);
      retry.searchParams.set('retry',String(Math.floor(Date.now()/30000)));
      attempts.push(api,retry);
    }
  }
  let last;
  for(const [n,endpoint] of attempts.entries()){
    if(n)await new Promise(resolve=>setTimeout(resolve,n===1?250:1200));
    const ctrl=new AbortController();
    const timer=setTimeout(()=>ctrl.abort(),n?6000:7500);
    try{
      const headers=endpoint.hostname==='api.github.com'?{Accept:'application/vnd.github.raw+json'}:{};
      const r=await fetch(endpoint,{cache:'no-store',credentials:'omit',headers,signal:ctrl.signal});
      if(!r.ok)throw new Error('Forecast HTTP '+r.status);
      const json=await r.json();
      return validate(json);
    }catch(error){
      last=error;
    }finally{clearTimeout(timer);}
  }
  throw last;
}
async function load(){
  if(inFlight||failed)return;
  inFlight=true;
  try{
    const source=new URL(url);
    source.searchParams.set('t',String(Math.floor(Date.now()/300000)));
    const fresh=await forecastJSON(source,obj=>{
      const candidate=checkRun(obj,solver);
      if(run&&(candidate.cycle<run.cycle||candidate.generated_at<run.generated_at))throw Error('Outdated snapshot');
      return candidate;
    });
    if(!run||run.generated_at!==fresh.generated_at||run.cycle!==fresh.cycle)await mount(fresh);
    lastFailed=false;
  }catch(error){
    console.warn('3D forecast:',error);
    if(!run){
      $('retry').hidden=false;
      fail('A complete '+label.toLowerCase()+' run is unavailable. Retry or select '+(momentum?'Mass':'Momentum')+' above.');
    }
    else if(!viewer||frame.dataset.ready!=='true')fail('The 3D wind layer could not start. Try the 2D wind map.');
    else lastFailed=true;
  }finally{
    inFlight=false;
    status();
  }
}
window.addEventListener('unhandledrejection',()=>fail('Could not initialize the 3D wind display. Try the 2D map.'));
window.addEventListener('error',()=>fail('The 3D view stopped responding. The 2D forecast is still available.'));
function canRender3D(){
  try {
    const gl=document.createElement('canvas').getContext('webgl2');
    if(!gl)return false;
    const supported=Boolean(gl.getExtension('EXT_color_buffer_float'));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return supported;
  }catch{return false;}
}
if(!canRender3D())fail('3D particles need WebGL 2 with floating-point support. The 2D wind map works without it.');
else {
  load();
  setInterval(status,60000);
  setInterval(()=>{if(!document.hidden)load();},300000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){status();load();}});
}
