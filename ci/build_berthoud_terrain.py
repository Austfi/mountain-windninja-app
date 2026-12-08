"""Build the local viewer's WGS84 DEM and matching relief from USGS 3DEP."""
from contextlib import ExitStack
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sys
import tempfile

import numpy as np
from PIL import Image
import rasterio
from rasterio.enums import Resampling
from rasterio.merge import merge
from rasterio.transform import from_origin
from rasterio.warp import reproject, transform_bounds
import requests
from requests.adapters import HTTPAdapter
from scipy.ndimage import gaussian_filter, maximum_filter
from urllib3.util.retry import Retry

WEST, SOUTH, EAST, NORTH = -106.027, 39.548, -105.527, 40.048
WIDTH = HEIGHT = 513
DX, DY = (EAST - WEST) / (WIDTH - 1), (NORTH - SOUTH) / (HEIGHT - 1)
TRANSFORM = from_origin(WEST - DX / 2, NORTH + DY / 2, DX, DY)
TILES = ("n40w106", "n40w107", "n41w106", "n41w107")
PRODUCT = "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/current"

def sha(path):
    with path.open("rb") as data:
        return hashlib.file_digest(data, "sha256").hexdigest()

def fetch(tile, directory, session):
    url=f"{PRODUCT}/{tile}/USGS_13_{tile}.tif"
    path=directory/f"{tile}.tif"
    with session.get(url, stream=True, timeout=(30, 180)) as response:
        response.raise_for_status()
        digest=hashlib.sha256()
        with path.open("wb") as handle:
            for block in response.iter_content(1024*1024):
                handle.write(block)
                digest.update(block)
        assert path.stat().st_size == int(response.headers.get("Content-Length",path.stat().st_size))
        record = {"tile":tile, "url":url, "sha256":digest.hexdigest(), "bytes":path.stat().st_size,
                  "last_modified":response.headers.get("Last-Modified")}
        version=response.headers.get("x-amz-version-id")
        if version and version!="null": record["s3_version_id"]=version
    print(tile,record["bytes"],record["sha256"],flush=True)
    return path,record

def sample(layers):
    src_crs=layers[0].crs
    assert all(ds.crs == src_crs and ds.count >=1 for ds in layers)
    bounds=transform_bounds("EPSG:4326",src_crs,WEST-0.002,SOUTH-0.002,EAST+0.002,NORTH+0.002)
    src, src_transform=merge(layers,bounds=bounds,indexes=[1],nodata=-9999,dtype="float32")
    out=np.full((HEIGHT, WIDTH),np.nan,dtype="float32")
    reproject(src[0],out,src_transform=src_transform,src_crs=src_crs,src_nodata=-9999,
              dst_transform=TRANSFORM,dst_crs="EPSG:4326",dst_nodata=np.nan,
              resampling=Resampling.average)
    if not np.isfinite(out).all():
        raise ValueError(f"DEM is missing {np.count_nonzero(~np.isfinite(out))} samples")
    z=np.rint(out).astype("<i2")
    if not (1700 < z.min() < 2800 and 4000 < z.max() < 4600):
        raise ValueError(f"Unexpected Colorado terrain range {z.min()}..{z.max()}")
    return z

def relief(z):
    z=z.astype(float)
    m_east=DX*111320*np.cos(np.deg2rad((NORTH+SOUTH)/2))
    d_south, d_east=np.gradient(z,DY*111132,m_east)
    normal=np.stack((-d_east,d_south,np.ones_like(z)),axis=-1)
    normal/=np.linalg.norm(normal,axis=-1,keepdims=True)
    def illumination(azimuth,altitude):
        az,alt=np.deg2rad([azimuth,altitude])
        light=np.array([np.sin(az)*np.cos(alt),np.cos(az)*np.cos(alt),np.sin(alt)])
        return np.clip(normal@light,0,1)
    lighting=.74*illumination(315,39)+.17*illumination(270,48)+.09*illumination(55,55)
    ridge=np.clip((z-gaussian_filter(z,sigma=5))/135,-1,1)
    light=np.clip(.52+.79*lighting+.055*ridge,.48,1.30)
    # Muted spruce in valley bottoms, pale alpine stone above treeline.
    breaks=[1750,2350,2700,3000,3350,3600,3900,4200,4500]
    colors=np.array([[77,94,76],[92,113,89],[98,122,98],[108,130,105],[143,153,123],
                     [178,174,147],[192,182,165],[208,202,192],[226,225,220]])
    rgb=np.stack([np.interp(z,breaks,channel) for channel in colors.T],axis=-1)*light[...,None]
    return Image.fromarray(np.uint8(np.clip(rgb,0,255)))

def validate(z, demo):
    assert len(z.tobytes())==WIDTH*HEIGHT*2
    points={"Berthoud Pass":(39.798,-105.777,3290,3600),
            "Grays Peak":(39.6339,-105.8176,4140,4420),
            "Torreys Peak":(39.6428,-105.8212,4140,4420)}
    checks={}
    for name,(lat,lon,minimum,maximum) in points.items():
        row,col=round((NORTH-lat)/DY),round((lon-WEST)/DX)
        elevation=int(z[row,col])
        if not minimum<=elevation<=maximum: raise ValueError((name,elevation))
        checks[name]={"latitude":lat,"longitude":lon,"sample_m":elevation}
    candidates=np.argwhere((z==maximum_filter(z,size=25)) & (z>3850))
    peaks=[]
    for row,col in sorted(candidates,key=lambda rc:-int(z[tuple(rc)])):
        if all(np.hypot(row-pr,col-pc)>28 for pr,pc in peaks):
            peaks.append((row,col))
        if len(peaks)==5: break
    assert len(peaks)>=3
    fields=[json.loads((demo/f"wind-{i}.json").read_text())["bounds"] for i in range(3)]
    assert all(WEST<f["west"]<f["east"]<EAST and SOUTH<f["south"]<f["north"]<NORTH for f in fields)
    return {"checkpoints":checks,"wind_bounds":fields[0],"peaks":[
        {"latitude":round(NORTH-row*DY,6),"longitude":round(WEST+col*DX,6),"sample_m":int(z[row,col])}
        for row,col in peaks]}

def main():
    demo=Path(sys.argv[1])
    output=demo/"terrain"
    output.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack, requests.Session() as session:
        session.mount("https://",HTTPAdapter(max_retries=Retry(total=3,backoff_factor=1,
                      status_forcelist=[429,500,502,503,504],allowed_methods=["GET"])))
        sources=[]; datasets=[]
        for tile in TILES:
            path,item=fetch(tile,Path(tmp),session)
            sources.append(item)
            datasets.append(stack.enter_context(rasterio.open(path)))
        z=sample(datasets)
    checks=validate(z,demo)
    z.tofile(output/"height.i16")
    relief(z).save(output/"relief.jpg",quality=94,subsampling=0,optimize=True)
    with Image.open(output/"relief.jpg") as jpg:
        assert jpg.size==(WIDTH,HEIGHT) and jpg.mode=="RGB"
    metadata={"west":WEST,"south":SOUTH,"east":EAST,"north":NORTH,"width":WIDTH,"height":HEIGHT,
        "min":int(z.min()),"max":int(z.max()),"units":"m","crs":"EPSG:4326",
        "encoding":"int16-le","row_order":"north-to-south","column_order":"west-to-east",
        "bounds_reference":"sample centers","vertical_datum":"NAVD88",
        "source":"USGS 3D Elevation Program, seamless 1/3 arc-second DEM",
        "attribution":"U.S. Geological Survey, 3D Elevation Program (3DEP), public domain",
        "source_url":"https://www.usgs.gov/3d-elevation-program/about-3dep-products-services",
        "sources":sources,"resampling":"Area average, nearest integer metre",
        "derivatives":"Hypsometric tint plus multidirectional hillshade computed from the exported elevations",
        "sha256":{name:sha(output/name) for name in ("height.i16","relief.jpg")},
        "generated_at":datetime.now(timezone.utc).isoformat(),"validation":checks}
    (output/"metadata.json").write_text(json.dumps(metadata,indent=2)+"\n")
    print(json.dumps({"range":[metadata["min"],metadata["max"]],"checks":checks,"sha256":metadata["sha256"]}))

if __name__=="__main__": main()
