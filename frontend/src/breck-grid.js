// WindNinja output is Earth-relative ENU on a north-first EPSG:32613 grid.
// Sample the two components separately. Interpolating bearings would be wrong at north.
const rad = Math.PI/180;
const clamp = (x,min,max) => Math.max(min, Math.min(max,x));
function utm(lon,lat) {
  const a=6378137, e=0.0066943799901413165, p=lat*rad, k=0.9996;
  const n=a/Math.sqrt(1-e*Math.sin(p)**2), t=Math.tan(p)**2, ep=e/(1-e);
  const c=ep*Math.cos(p)**2, b=Math.cos(p)*(lon+105)*rad;
  const m=a*((1-e/4-3*e**2/64-5*e**3/256)*p
    -(3*e/8+3*e**2/32+45*e**3/1024)*Math.sin(2*p)
    +(15*e**2/256+45*e**3/1024)*Math.sin(4*p)-35*e**3/3072*Math.sin(6*p));
  return [
    500000+k*n*(b+(1-t+c)*b**3/6+(5-18*t+t*t+72*c-58*ep)*b**5/120),
    k*(m+n*Math.tan(p)*(b*b/2+(5-t+9*c+4*c*c)*b**4/24+(61-58*t+t*t+600*c-330*ep)*b**6/720))
  ];
}

export function checkRun(d,expected="mass_conservation") {
  const finiteArray=(a,min,max)=>Array.isArray(a)&&a.length===10000&&a.every(x=>Number.isFinite(x)&&x>=min&&x<=max);
  const date=s=>typeof s==='string'&&s.endsWith('Z')&&Number.isFinite(Date.parse(s));
  if(!d || d.replay!==false || d.windninja_version!=='4.0.0' ||
    !['mass_conservation','momentum'].includes(expected)||d.solver!==expected||
    !(d.vegetation==='landfire_2025'||(expected==='mass_conservation'&&d.vegetation==='trees'))||
    d.crs!=='EPSG:32613'||d.width!==100||d.height!==100||
    d.height_m!==10||d.resolution_m!==100||d.wind_units!=='m/s'||d.row_order!=='north-to-south'||
    !Number.isFinite(d.x0)||!Number.isFinite(d.y0)||d.model!=='HRRR'||
    !date(d.cycle)||!date(d.generated_at)||Date.parse(d.generated_at)<Date.parse(d.cycle)||
    !finiteArray(d.elevation,1800,4600)||!Array.isArray(d.hours)||d.hours.length!==6||
    d.hours.some((h,i)=>!date(h.valid_time)||!Number.isInteger(h.lead)||h.lead<1||h.lead>18||
      Date.parse(h.valid_time)!==Date.parse(d.cycle)+h.lead*3600000||
      (i>0&&d.hours[i-1].lead+1!==h.lead)||!finiteArray(h.u,-180,180)||!finiteArray(h.v,-180,180))) {
    throw new Error('The forecast failed its grid or time checks.');
  }
  const [cx,cy]=utm(-106.101,39.474);
  if(Math.hypot(d.x0+5000-cx,d.y0+5000-cy)>300)throw new Error('Unexpected domain.');
  return d;
}

function sample(values,w,h,x,y){
  const i=clamp(Math.floor(x),0,w-2),j=clamp(Math.floor(y),0,h-2);
  const fx=clamp(x-i,0,1),fy=clamp(y-j,0,1),a=j*w+i;
  return (values[a]*(1-fx)+values[a+1]*fx)*(1-fy)+(values[a+w]*(1-fx)+values[a+w+1]*fx)*fy;
}

export function prepare(d,expected="mass_conservation") {
  checkRun(d,expected);
  let lon=-106.101, lat=39.474;
  for(let i=0;i<4;i++){
    const [x,y]=utm(lon,lat);
    lon+=(d.x0+5000-x)/(111320*Math.cos(lat*rad));
    lat+=(d.y0+5000-y)/111100;
  }
  // Inscribe an unrotated geographic rectangle in the projected domain.
  // Approximately 130 m trimmed per side keeps all interpolation stencils inside.
  const dx=4870/(111500*Math.cos(lat*rad)),dy=4870/111100;
  const bounds={west:lon-dx,east:lon+dx,south:lat-dy,north:lat+dy};
  const width=128,height=128,coords=[];
  for(let j=0;j<height;j++)for(let i=0;i<width;i++){
    const [east,north]=utm(bounds.west+2*dx*i/(width-1),bounds.north-2*dy*j/(height-1));
    const x=(east-d.x0)/100-.5,y=(d.y0+10000-north)/100-.5;
    if(x<0||x>99||y<0||y>99)throw new Error('Out-of-domain terrain sample');
    coords.push([x,y]);
  }
  const regrid=xs=>coords.map(([x,y])=>sample(xs,100,100,x,y));
  const elevation=regrid(d.elevation);
  const elevationAt=(x,y)=>sample(elevation,width,height,(x-bounds.west)*(width-1)/(2*dx),
                                                 (bounds.north-y)*(height-1)/(2*dy));
  const centerZ=elevationAt(lon,lat);
  // The upstream GPU implementation (flipY=false) reads texel row 0 at
  // minimum latitude. Canvas raster row 0 is at maximum latitude.
  function southFirst(a){
    const out=new Array(a.length);
    for(let i=0;i<a.length;i++)out[i]=a[(height-1-Math.floor(i/width))*width+(i%width)];
    return out;
  }
  const fields=d.hours.map((h,timestep_index)=>{
    const u=regrid(h.u),v=regrid(h.v);
    const magnitudes=u.map((x,i)=>Math.hypot(x,v[i]));
    const raster={forecast_id:d.solver+"-"+d.generated_at,timestep_index,timestep_count:d.hours.length,
      valid_time:h.valid_time,width,height,bounds,u,v,
      speed_min:Math.min(...magnitudes),speed_max:Math.max(...magnitudes)};
    return {raster,particles:{...raster,u:southFirst(u),v:southFirst(v)}};
  });
  return {lon,lat,centerZ,bounds,elevation,elevationAt,width,height,fields,
    lift:Math.ceil(Math.max(...d.elevation)-centerZ+50)};
}
