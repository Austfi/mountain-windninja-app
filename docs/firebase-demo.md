# Berthoud Pass demo

The Firebase build displays a completed three-hour HRRR run at Berthoud Pass.
The normal Vite build still connects to FastAPI.

### December 8 preview check

The [review preview](https://mountainwindninja--berthoud-demo-p6b49ycc.web.app/) uses Firebase Hosting version `cd1abebfe540d64b` and expires December 14, 2026. Desktop and mobile Chromium verified direct-link refresh, the 04:00, 05:00 and 06:00 UTC forecast hours, and all seven downloads. Cesium World Terrain returned HTTP 401 with `INVALID_TOKEN` for the configured browser token. Repeat the terrain, imagery, arrows and particles checks after replacing the token and redeploying the preview. [Browser results](https://github.com/Austfi/mountain-windninja-app/actions/runs/47979906714/attempts/2)

### Building and publishing

1. The release branch includes the completed forecast. To generate a new example, follow the [workflow used for this run](https://github.com/Austfi/mountain-windninja-app/blob/13622aabedf226b62b4f49b762da3134240b3b90/.github/workflows/berthoud-demo.yml). It runs three hours of HRRR forcing at 39.798, -105.777 using the mass-conservation solver, a 6 km domain and a 10 m wind height. Each hour needs its own solver output directory because the image reuses the raster filenames.
2. For a new export, the workflow verifies each hourly configuration and runs `python3 scripts/export_berthoud_demo.py FORECAST_UUID`. Review the six grids, three wind fields and HRRR cycles before committing the data. [Verified release run](https://github.com/Austfi/mountain-windninja-app/actions/runs/47977324974)
3. With Node 22 or newer, run `npm --prefix frontend ci`. Set the public read-only Cesium ion token in the ignored file `frontend/.env.demo.local` as `VITE_CESIUM_ION_TOKEN`, or load it from Secret Manager into the build environment using the commands below. Allow the actual preview URL, the project's Firebase Hosting URL and mountainwindninja.com in Cesium ion.
4. Sign in with `firebase login` and check the project and Hosting site IDs with `firebase hosting:sites:list --project mountainwindninja`. Deploy a preview with `firebase hosting:channel:deploy berthoud-demo --project mountainwindninja`. Verify terrain, arrows, particles, three valid times, file downloads and direct-link refresh. Include the preview URL and source commit in the upstream pull request.
5. From a clean checkout of the maintainer's merged commit, run `firebase deploy --only hosting --project mountainwindninja`. Record the commit and Hosting release. Test the Firebase site first.
6. Add mountainwindninja.com in Firebase Hosting, then add www.mountainwindninja.com as a redirect to the apex. Inventory the Spaceship zone and save the prior values for any affected records. Apply the records requested by Firebase and verify authoritative DNS, public DNS, TLS and the redirect with a forecast path and query string.

### Using Secret Manager

Set `CESIUM_ION_TOKEN` once with `firebase functions:secrets:set CESIUM_ION_TOKEN --project mountainwindninja` and enter the token at the prompt. Before deploying from the same shell, load the value into Vite's build environment.

```sh
VITE_CESIUM_ION_TOKEN="$(firebase functions:secrets:access CESIUM_ION_TOKEN --project mountainwindninja)" && export VITE_CESIUM_ION_TOKEN
```

The built viewer uses this browser token to request terrain and imagery directly from Cesium. Limit the token to the `assets:read` scope and the site's allowed URLs.
