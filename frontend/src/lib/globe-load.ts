import {
  BingMapsImageryProvider,
  IonImageryProvider,
  IonWorldImageryStyle,
  createWorldTerrainAsync,
  type Viewer as CesiumViewer,
} from "cesium";

export const GLOBE_LOAD_ATTEMPTS = 3;

const ATTEMPT_TIMEOUT_MS = 10_000;
const CHECK_INTERVAL_MS = 200;

type PromiseCache = Record<string, Promise<unknown>>;

let activeLoad = 0;

export async function ensureGlobeLoaded(
  viewer: CesiumViewer,
  isCancelled: () => boolean,
  onAttempt: (attempt: number) => void,
  replaceFirst = false,
): Promise<boolean> {
  const loadId = ++activeLoad;
  const isStale = () =>
    isCancelled() || loadId !== activeLoad || viewer.isDestroyed();
  let terrainFailed = false;

  for (let attempt = 1; attempt <= GLOBE_LOAD_ATTEMPTS; attempt += 1) {
    if (isStale()) return false;
    onAttempt(attempt);

    if (terrainFailed) {
      terrainFailed = false;
      const replaced = await replaceTerrain(viewer, isStale);
      if (!replaced) continue;
    }

    if (attempt > 1 || replaceFirst) {
      const replaced = await replaceBaseImagery(viewer, isStale);
      if (!replaced) continue;
    }

    const drawn = await waitForGround(viewer, isStale);
    if (isStale()) return false;
    if (drawn) return true;
    await releaseUnusableImageryRequests();
    if (isBaseImageryReady(viewer)) terrainFailed = true;
  }

  return false;
}

function isBaseImageryReady(viewer: CesiumViewer): boolean {
  return Boolean(viewer.imageryLayers.get(0)?.ready);
}

function isGroundVisible(viewer: CesiumViewer): boolean {
  if (!isBaseImageryReady(viewer)) return false;
  if (!viewer.scene.globe.tilesLoaded) return false;
  const waiting = readTilesWaiting(viewer);
  return waiting === null || waiting === 0;
}

async function replaceBaseImagery(
  viewer: CesiumViewer,
  isStale: () => boolean,
): Promise<boolean> {
  try {
    await releaseUnusableImageryRequests();
    if (isStale()) return false;
    const provider = await IonImageryProvider.fromAssetId(
      IonWorldImageryStyle.AERIAL,
    );
    if (isStale()) return false;
    const baseLayer = viewer.imageryLayers.get(0);
    const layer = viewer.imageryLayers.addImageryProvider(provider);
    viewer.imageryLayers.lowerToBottom(layer);
    if (baseLayer && baseLayer !== layer) {
      viewer.imageryLayers.remove(baseLayer, true);
    }
    return true;
  } catch {
    await releaseUnusableImageryRequests();
    return false;
  }
}

async function replaceTerrain(
  viewer: CesiumViewer,
  isStale: () => boolean,
): Promise<boolean> {
  try {
    const provider = await createWorldTerrainAsync();
    if (isStale()) return false;
    viewer.terrainProvider = provider;
    return true;
  } catch {
    return false;
  }
}

function waitForGround(
  viewer: CesiumViewer,
  isStale: () => boolean,
): Promise<boolean> {
  return new Promise((resolve) => {
    if (isGroundVisible(viewer)) {
      resolve(true);
      return;
    }

    let settled = false;
    let readyStreak = 0;
    let interval = 0;
    let timeout = 0;
    let removeLayerError = () => {};
    const finish = (drawn: boolean) => {
      if (settled) return;
      settled = true;
      window.clearInterval(interval);
      window.clearTimeout(timeout);
      removeLayerError();
      resolve(drawn);
    };

    interval = window.setInterval(() => {
      if (isStale()) {
        finish(false);
        return;
      }
      if (!isGroundVisible(viewer)) {
        readyStreak = 0;
        return;
      }
      readyStreak += 1;
      if (readyStreak >= 2) finish(true);
    }, CHECK_INTERVAL_MS);
    timeout = window.setTimeout(() => finish(false), ATTEMPT_TIMEOUT_MS);
    removeLayerError = watchBaseLayerError(viewer, () => finish(false));
  });
}

function watchBaseLayerError(
  viewer: CesiumViewer,
  onError: () => void,
): () => void {
  const layer = viewer.imageryLayers.get(0);
  if (!layer) return () => {};
  return layer.errorEvent.addEventListener(onError);
}

function readTilesWaiting(viewer: CesiumViewer): number | null {
  const globe = viewer.scene.globe as {
    _surface?: { _debug?: { tilesWaitingForChildren?: number } };
  };
  const waiting = globe._surface?._debug?.tilesWaitingForChildren;
  return typeof waiting === "number" ? waiting : null;
}

async function releaseUnusableImageryRequests(): Promise<void> {
  const caches = [
    (IonImageryProvider as unknown as { _endpointCache?: PromiseCache })
      ._endpointCache,
    (BingMapsImageryProvider as unknown as { _metadataCache?: PromiseCache })
      ._metadataCache,
  ];
  await Promise.all(
    caches.map((cache) => (cache ? releaseUnusablePromises(cache) : undefined)),
  );
}

// Cesium stores one shared startup promise for Bing imagery. A rejection or a
// request that never finishes is reused by the next map, so the ground stays blank.
async function releaseUnusablePromises(cache: PromiseCache): Promise<void> {
  await Promise.all(
    Object.entries(cache).map(async ([key, promise]) => {
      const state = await Promise.race([
        promise.then(
          () => "fulfilled" as const,
          () => "rejected" as const,
        ),
        new Promise<"pending">((resolve) => {
          window.setTimeout(() => resolve("pending"), 0);
        }),
      ]);
      if (state === "fulfilled") return;
      delete cache[key];
      promise.catch(() => undefined);
    }),
  );
}
