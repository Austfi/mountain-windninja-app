import {
  Cartographic,
  sampleTerrainMostDetailed,
  type TerrainProvider,
} from "cesium";

const SINGLE_HEIGHT_ATTEMPTS = 4;
const SINGLE_HEIGHT_RETRY_DELAY_MS = 200;

let terrainSampleQueue: Promise<void> = Promise.resolve();
let activeTerrainProvider: TerrainProvider | null = null;
const terrainHeightCache = new Map<string, number>();

export function terrainHeightsFor(terrainProvider: TerrainProvider): {
  heights: Map<string, number>;
  providerChanged: boolean;
} {
  const providerChanged =
    activeTerrainProvider !== null &&
    activeTerrainProvider !== terrainProvider;
  if (activeTerrainProvider !== terrainProvider) {
    terrainHeightCache.clear();
    activeTerrainProvider = terrainProvider;
  }
  return { heights: terrainHeightCache, providerChanged };
}

export function enqueueTerrainSample<T>(
  sample: () => Promise<T>,
): Promise<T> {
  const run = terrainSampleQueue.then(sample, sample);
  terrainSampleQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export async function sampleMostDetailedHeight(
  terrainProvider: TerrainProvider,
  longitude: number,
  latitude: number,
): Promise<number | null> {
  for (let attempt = 1; attempt <= SINGLE_HEIGHT_ATTEMPTS; attempt += 1) {
    const height = await enqueueTerrainSample(async () => {
      const [sampled] = await sampleTerrainMostDetailed(
        terrainProvider,
        [Cartographic.fromDegrees(longitude, latitude)],
      );
      return sampled?.height;
    });
    if (typeof height === "number" && Number.isFinite(height)) {
      return height;
    }
    if (attempt < SINGLE_HEIGHT_ATTEMPTS) {
      await delay(SINGLE_HEIGHT_RETRY_DELAY_MS);
    }
  }
  return null;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, milliseconds);
  });
}
