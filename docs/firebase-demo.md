# Berthoud Pass demo

The Firebase build displays a completed three-hour HRRR run at Berthoud Pass.
The normal Vite build still connects to FastAPI.

1. Start the local app and its WindNinja Docker image. Submit a three-hour HRRR run centered at 39.798, -105.777. Select a start time on an exact UTC hour. Use the mass-conservation solver, a 6 km domain and a 10 m output height. Record the forecast ID when the job completes.
2. From the repository root, run `python3 scripts/export_berthoud_demo.py FORECAST_UUID`. Review the six grids, the three wind fields and the HRRR cycles in the exported provenance file. Commit the verified export separately.
3. With Node 22 or newer, run `npm --prefix frontend ci`. Set the public read-only Cesium ion token in `frontend/.env.demo.local` as `VITE_CESIUM_ION_TOKEN`. Allow the actual Firebase preview and live origins, and mountainwindninja.com. Keep the environment file outside Git.
4. Sign in with `firebase login` and check the project and Hosting site IDs with `firebase hosting:sites:list --project mountainwindninja`. Deploy a preview with `firebase hosting:channel:deploy berthoud-demo --project mountainwindninja`. Verify terrain, arrows, particles, three valid times, file downloads and direct-link refresh. Include the preview URL and source commit in the upstream pull request.
5. From a clean checkout of the maintainer's merged commit, run `firebase deploy --only hosting --project mountainwindninja`. Record the commit and Hosting release. Test the Firebase site first.
6. Add mountainwindninja.com in Firebase Hosting, then add www.mountainwindninja.com as a redirect to the apex. Inventory the Spaceship zone and save the prior values for any affected records. Apply the records requested by Firebase and verify authoritative DNS, public DNS, TLS and the redirect with a forecast path and query string.
