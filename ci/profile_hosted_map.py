"""Single-run timings on Chromium/SwiftShader at two viewport sizes. No live writes."""
import json
import time
from playwright.sync_api import sync_playwright

BASE = "https://mountainwindninja--berthoud-demo-p6b49ycc.web.app"
MESH = """() => {
  const canvas=document.querySelector('.cesium-widget canvas');
  if (!canvas) return false;
  for(let e=canvas;e;e=e.parentElement){
    const k=Object.keys(e).find(k=>k.startsWith('__reactFiber$'));
    for(let f=e[k];f;f=f.return) for(let s=f.memoizedState;s;s=s.next) {
      for(let v of [s.memoizedState,s.memoizedState?.current]){
        if(!v?.scene?.globe || !v.camera?.getPickRay) continue;
        const globe=v.scene.globe, heights=[];
        for(const x of [.40,.5,.60]) for(const y of [.40,.50,.60]) {
          const ray=v.camera.getPickRay({x:x*canvas.clientWidth,y:y*canvas.clientHeight});
          const pos=globe.pick(ray,v.scene); if(pos) heights.push(globe.ellipsoid.cartesianToCartographic(pos).height);
        }
        if(heights.length>=5 && Math.min(...heights)>2000 && Math.max(...heights)-Math.min(...heights)>30){
          window.measuredViewer=v; return true;
        }
      }
    }
  }
  return false;
}"""


def measure(browser, width, height, mobile):
    context=browser.new_context(viewport={"width":width,"height":height},is_mobile=mobile,
                                has_touch=mobile,device_scale_factor=1,service_workers="block")
    page=context.new_page()
    page.set_default_timeout(90000)
    page.goto(BASE,wait_until="commit")
    page.get_by_role("heading",name="Berthoud Pass forecast").wait_for()
    heading=page.evaluate("performance.now()")
    page.get_by_role("button",name="Next timestep").wait_for()
    controls=page.evaluate("performance.now()")
    page.wait_for_function(MESH,polling=150,timeout=90000)
    ready=page.evaluate("performance.now()")
    resource=page.evaluate("""() => {
      const r=performance.getEntriesByType('resource').filter(r=>r.responseEnd>0)
      return {transfer_bytes:r.reduce((s,e)=>s+e.transferSize,0),requests:r.length,
              slowest:r.sort((a,b)=>b.duration-a.duration).slice(0,4).map(e=>[
              new URL(e.name).pathname.split('/').pop().slice(-55),Math.round(e.duration)])}
    }""")
    report={"viewport":[width,height],"heading_ms":round(heading),"wind_controls_ms":round(controls),
            "mountain_mesh_and_controls_ms":round(ready),"network_to_mesh":resource,"modes":{}}
    canvas=page.locator('.cesium-widget canvas').first
    for name in ('Arrows','Particles'):
        page.get_by_role('button',name=name,exact=True).click()
        canvas.scroll_into_view_if_needed()
        page.wait_for_timeout(1500)
        box=canvas.bounding_box()
        x,y=box['x']+box['width']*.5,box['y']+box['height']*.5
        page.mouse.move(x,y)
        page.evaluate("""() => {
          const v=window.measuredViewer;
          window.frames=[];window.begin=performance.now();window.pose=v.camera.positionWC.clone()
          window.unlisten=v.scene.postRender.addEventListener(()=>window.frames.push(performance.now()))
        }""")
        page.mouse.down()
        for i in range(1,13):
            page.mouse.move(x+i*box['width']*.008,y+i*box['height']*.002)
            page.wait_for_timeout(150)
        page.mouse.up()
        metrics=page.evaluate("""() => {
          window.unlisten();
          const end=performance.now(), frames=window.frames, pos=window.measuredViewer.camera.positionWC;
          const intervals=frames.slice(1).map((v,i)=>v-frames[i]).sort((a,b)=>a-b);
          const p=(q)=>intervals.length ? Math.round(intervals[Math.floor((intervals.length-1)*q)]) : null;
          return {rendered_frames:frames.length,sample_ms:Math.round(end-window.begin),
                  rendered_fps:+(frames.length*1000/(end-window.begin)).toFixed(1),
                  median_interval_ms:p(.5),p95_interval_ms:p(.95),
                  camera_travel_m:Math.round(Math.hypot(pos.x-window.pose.x,pos.y-window.pose.y,pos.z-window.pose.z))}
        }""")
        report['modes'][name]=metrics
        page.get_by_role('button',name='Reset view').click()
    print(json.dumps(report),flush=True)
    context.close()


with sync_playwright() as p:
    browser=p.chromium.launch(args=['--use-gl=angle','--use-angle=swiftshader',
                                    '--enable-unsafe-swiftshader','--enable-webgl','--ignore-gpu-blocklist'])
    for width,height,mobile in [(1440,900,False),(390,844,True)]:
        measure(browser,width,height,mobile)
    browser.close()
