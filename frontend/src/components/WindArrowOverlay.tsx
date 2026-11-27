import { useCallback, useEffect, useRef } from "react";
import {
  Cartographic,
  Cartesian3,
  Material,
  PolylineCollection,
  sampleTerrainMostDetailed,
  type TerrainProvider,
  type Viewer as CesiumViewer,
} from "cesium";
import type { WindFieldResponse } from "@/api/types";
import {
  buildArrowsFromWindField,
  computeSubsampleStep,
  type ArrowData,
  type GeographicCoordinate,
} from "@/lib/wind-arrows";
import type { ArrowVisualizationSettings } from "@/lib/wind-visualization-settings";
import {
  beginWindDiagnosticRebuild,
  endWindDiagnosticRebuild,
  finishWindDiagnosticPhase,
  getWindDiagnosticObjectId,
  markWindSceneMutation,
  nextWindDiagnosticId,
  recordWindDiagnosticEvent,
  setLatestWindCollection,
  startWindDiagnosticPhase,
  updateWindDiagnosticContext,
} from "@/lib/wind-visualization-diagnostics";

interface WindArrowOverlayProps {
  viewer: CesiumViewer | null;
  windData: WindFieldResponse | null;
  settings: ArrowVisualizationSettings;
  visible?: boolean;
  heightAboveGround: number;
  mountReason: "initial" | "remount";
}

export default function WindArrowOverlay({
  viewer,
  windData,
  settings,
  visible = true,
  heightAboveGround,
  mountReason,
}: WindArrowOverlayProps) {
  const polylineCollectionRef = useRef<PolylineCollection | null>(null);
  const cameraListenerRef = useRef<(() => void) | null>(null);
  const generationRef = useRef(0);
  const lastRequestedStepRef = useRef(-1);
  const heightCacheRef = useRef(new Map<string, number>());
  const terrainProviderRef = useRef<TerrainProvider | null>(null);
  const settingsRef = useRef(settings);
  const heightAboveGroundRef = useRef(heightAboveGround);
  const visibleRef = useRef(visible);
  const previousRenderInputsRef = useRef<{
    viewer: CesiumViewer;
    windData: WindFieldResponse;
    settings: ArrowVisualizationSettings;
    heightAboveGround: number;
  } | null>(null);

  settingsRef.current = settings;
  heightAboveGroundRef.current = heightAboveGround;
  visibleRef.current = visible;

  const invalidatePendingRebuilds = useCallback(() => {
    generationRef.current += 1;
  }, []);

  const rebuildArrows = useCallback(
    async (
      step: number,
      renderSettings: ArrowVisualizationSettings,
      renderHeightAboveGround: number,
      trigger: string,
    ) => {
      if (!viewer || !windData) return;

      const generation = ++generationRef.current;
      const rebuildId = nextWindDiagnosticId("rebuild");
      const viewerId = getWindDiagnosticObjectId(viewer, "viewer");
      const totalPhase = startWindDiagnosticPhase("arrows.total-rebuild", {
        rebuildId,
        generation,
        trigger,
      });
      let disposition = "failed";

      lastRequestedStepRef.current = step;
      beginWindDiagnosticRebuild(rebuildId, generation, {
        trigger,
        step,
        viewerId,
        visible: visibleRef.current,
        heightAboveGround: renderHeightAboveGround,
        settings: renderSettings,
        primitiveCountBefore: viewer.scene.primitives.length,
      });

      try {
        const terrainProvider = viewer.terrainProvider;
        if (terrainProviderRef.current !== terrainProvider) {
          recordWindDiagnosticEvent("arrows.terrain-provider-change", {
            rebuildId,
            generation,
          });
          terrainProviderRef.current = terrainProvider;
          heightCacheRef.current.clear();
        }

        const geometryPhase = startWindDiagnosticPhase(
          "arrows.geometry",
          { rebuildId, generation },
        );
        const { arrows, stats } = buildArrowsFromWindField(
          windData,
          step,
          renderSettings,
        );
        finishWindDiagnosticPhase(geometryPhase, {
          rebuildId,
          generation,
          step,
          ...stats,
        });

        const deduplicationPhase = startWindDiagnosticPhase(
          "arrows.coordinate-deduplication",
          { rebuildId, generation },
        );
        const coordinates = collectUniqueCoordinates(arrows);
        finishWindDiagnosticPhase(deduplicationPhase, {
          rebuildId,
          generation,
          arrowCount: arrows.length,
          uniqueCoordinates: coordinates.size,
        });

        const nextHeightCache = new Map<string, number>();
        const missingKeys: string[] = [];
        const missingPositions: Cartographic[] = [];
        let cacheHits = 0;

        for (const [key, coordinate] of coordinates) {
          const cachedHeight = heightCacheRef.current.get(key);
          if (cachedHeight !== undefined) {
            nextHeightCache.set(key, cachedHeight);
            cacheHits += 1;
            continue;
          }
          missingKeys.push(key);
          missingPositions.push(
            Cartographic.fromDegrees(
              coordinate.longitude,
              coordinate.latitude,
            ),
          );
        }

        recordWindDiagnosticEvent("arrows.height-cache", {
          rebuildId,
          generation,
          uniqueCoordinates: coordinates.size,
          cacheHits,
          cacheMisses: missingPositions.length,
        });

        let finiteSampledHeights = 0;
        let invalidSampledHeights = 0;
        if (missingPositions.length > 0) {
          const terrainPhase = startWindDiagnosticPhase(
            "arrows.terrain-sampling",
            {
              rebuildId,
              generation,
              requestedPositions: missingPositions.length,
            },
          );
          try {
            const sampledPositions = await sampleTerrainMostDetailed(
              terrainProvider,
              missingPositions,
            );
            sampledPositions.forEach((position, index) => {
              const key = missingKeys[index];
              if (key && Number.isFinite(position.height)) {
                nextHeightCache.set(key, position.height);
                finiteSampledHeights += 1;
              } else {
                invalidSampledHeights += 1;
              }
            });
            invalidSampledHeights += Math.max(
              0,
              missingPositions.length - sampledPositions.length,
            );
            finishWindDiagnosticPhase(terrainPhase, {
              rebuildId,
              generation,
              returnedPositions: sampledPositions.length,
              finiteSampledHeights,
              invalidSampledHeights,
            });
          } catch (error) {
            finishWindDiagnosticPhase(terrainPhase, {
              rebuildId,
              generation,
              error: String(error),
            });
            recordWindDiagnosticEvent("arrows.terrain-sampling-error", {
              rebuildId,
              generation,
              error: String(error),
            });
            console.warn("Unable to sample terrain for wind arrows", error);
            if (generation === generationRef.current) {
              lastRequestedStepRef.current = -1;
            }
            disposition = "terrain-error";
            return;
          }
        }

        if (generation !== generationRef.current) {
          disposition = "stale-generation";
          recordWindDiagnosticEvent("arrows.rebuild-discarded", {
            rebuildId,
            generation,
            currentGeneration: generationRef.current,
            reason: disposition,
          });
          return;
        }

        if (viewer.isDestroyed()) {
          disposition = "destroyed-viewer";
          recordWindDiagnosticEvent("arrows.rebuild-discarded", {
            rebuildId,
            generation,
            reason: disposition,
          });
          return;
        }

        const collectionPhase = startWindDiagnosticPhase(
          "arrows.collection-construction",
          { rebuildId, generation },
        );
        const collectionResult = buildPolylineCollection(
          arrows,
          nextHeightCache,
          renderHeightAboveGround + renderSettings.visualLiftM,
          renderSettings.lineWidthPx,
          windData.width,
          windData.height,
        );
        const { collection } = collectionResult;
        const collectionId = getWindDiagnosticObjectId(
          collection,
          "collection",
        );
        finishWindDiagnosticPhase(collectionPhase, {
          rebuildId,
          generation,
          collectionId,
          ...collectionResult.stats,
        });

        collection.show = visibleRef.current;
        const addPhase = startWindDiagnosticPhase(
          "arrows.primitive-add",
          { rebuildId, generation, collectionId },
        );
        viewer.scene.primitives.add(collection);
        finishWindDiagnosticPhase(addPhase, {
          rebuildId,
          generation,
          collectionId,
          primitiveCountAfterAdd: viewer.scene.primitives.length,
        });
        markWindSceneMutation("arrows.collection-added", {
          rebuildId,
          generation,
          collectionId,
          polylineCount: collection.length,
        });

        if (import.meta.env.DEV) {
          const firstPostRenderStartedAt = performance.now();
          const removePostRenderListener =
            viewer.scene.postRender.addEventListener(() => {
              removePostRenderListener();
              recordWindDiagnosticEvent(
                "arrows.collection-first-post-render",
                {
                  rebuildId,
                  generation,
                  collectionId,
                  durationMs:
                    performance.now() - firstPostRenderStartedAt,
                  isCurrent:
                    polylineCollectionRef.current === collection,
                },
              );
            });
        }

        const previousCollection = polylineCollectionRef.current;
        const previousCollectionId = previousCollection
          ? getWindDiagnosticObjectId(previousCollection, "collection")
          : null;
        const primitiveCountBeforeSwap =
          viewer.scene.primitives.length;
        polylineCollectionRef.current = collection;
        heightCacheRef.current = nextHeightCache;
        setLatestWindCollection(collectionId);

        const removalPhase = startWindDiagnosticPhase(
          "arrows.collection-removal",
          {
            rebuildId,
            generation,
            previousCollectionId,
          },
        );
        const removedPrevious = removeCollection(
          viewer,
          previousCollection,
        );
        finishWindDiagnosticPhase(removalPhase, {
          rebuildId,
          generation,
          previousCollectionId,
          removedPrevious,
          primitiveCountAfterRemoval:
            viewer.scene.primitives.length,
        });

        recordWindDiagnosticEvent("arrows.collection-swap", {
          rebuildId,
          generation,
          collectionId,
          previousCollectionId,
          primitiveCountBeforeSwap,
          primitiveCountAfterSwap: viewer.scene.primitives.length,
          cacheSize: nextHeightCache.size,
        });
        updateWindDiagnosticContext({
          arrowCollection: {
            collectionId,
            generation,
            step,
            selection: stats,
            uniqueCoordinates: coordinates.size,
            cacheHits,
            cacheMisses: missingPositions.length,
            finiteSampledHeights,
            invalidSampledHeights,
            ...collectionResult.stats,
          },
        });
        disposition = "completed";
      } finally {
        finishWindDiagnosticPhase(totalPhase, {
          rebuildId,
          generation,
          disposition,
        });
        endWindDiagnosticRebuild(
          rebuildId,
          disposition,
          {
            generation,
            currentGeneration: generationRef.current,
            primitiveCount: viewer.isDestroyed()
              ? null
              : viewer.scene.primitives.length,
          },
        );
      }
    },
    [viewer, windData],
  );

  useEffect(() => {
    if (!viewer || !windData) return;

    const viewerId = getWindDiagnosticObjectId(viewer, "viewer");
    recordWindDiagnosticEvent("arrows.overlay-mount", {
      viewerId,
      mountReason,
      windWidth: windData.width,
      windHeight: windData.height,
    });
    const removeListener = viewer.camera.moveEnd.addEventListener(() => {
      const currentSettings = settingsRef.current;
      const step = computeSubsampleStep(
        viewer.camera.positionCartographic.height,
        currentSettings,
      );
      recordWindDiagnosticEvent("arrows.camera-move-end", {
        viewerId,
        requestedStep: step,
        lastRequestedStep: lastRequestedStepRef.current,
        cameraAltitude: viewer.camera.positionCartographic.height,
      });
      if (step !== lastRequestedStepRef.current) {
        void rebuildArrows(
          step,
          currentSettings,
          heightAboveGroundRef.current,
          "camera-density-threshold",
        );
      }
    });
    cameraListenerRef.current = removeListener;
    recordWindDiagnosticEvent("arrows.camera-listener-added", {
      viewerId,
    });

    return () => {
      recordWindDiagnosticEvent("arrows.overlay-unmount", {
        viewerId,
        activeCollectionId: polylineCollectionRef.current
          ? getWindDiagnosticObjectId(
              polylineCollectionRef.current,
              "collection",
            )
          : null,
      });
      invalidatePendingRebuilds();
      lastRequestedStepRef.current = -1;
      cameraListenerRef.current?.();
      cameraListenerRef.current = null;
      recordWindDiagnosticEvent("arrows.camera-listener-removed", {
        viewerId,
      });
      const removedCollection = polylineCollectionRef.current;
      const removedCollectionId = removedCollection
        ? getWindDiagnosticObjectId(removedCollection, "collection")
        : null;
      const removed = removeCollection(viewer, removedCollection);
      recordWindDiagnosticEvent("arrows.collection-cleanup", {
        viewerId,
        collectionId: removedCollectionId,
        removed,
        primitiveCount: viewer.isDestroyed()
          ? null
          : viewer.scene.primitives.length,
      });
      polylineCollectionRef.current = null;
      setLatestWindCollection(null);
      updateWindDiagnosticContext({ arrowCollection: null });
      heightCacheRef.current.clear();
      terrainProviderRef.current = null;
    };
  }, [
    viewer,
    windData,
    mountReason,
    rebuildArrows,
    invalidatePendingRebuilds,
  ]);

  useEffect(() => {
    if (!viewer || !windData) return;

    const step = computeSubsampleStep(
      viewer.camera.positionCartographic.height,
      settings,
    );
    const previousInputs = previousRenderInputsRef.current;
    let trigger: string = mountReason;
    if (previousInputs) {
      if (previousInputs.viewer !== viewer) {
        trigger = "viewer";
      } else if (previousInputs.windData !== windData) {
        trigger = "wind-data";
      } else if (previousInputs.settings !== settings) {
        trigger = "settings";
      } else if (
        previousInputs.heightAboveGround !== heightAboveGround
      ) {
        trigger = "wind-height";
      }
    }
    previousRenderInputsRef.current = {
      viewer,
      windData,
      settings,
      heightAboveGround,
    };
    void rebuildArrows(
      step,
      settings,
      heightAboveGround,
      trigger,
    );
  }, [
    viewer,
    windData,
    settings,
    heightAboveGround,
    mountReason,
    rebuildArrows,
  ]);

  useEffect(() => {
    if (polylineCollectionRef.current) {
      polylineCollectionRef.current.show = visible;
      const collectionId = getWindDiagnosticObjectId(
        polylineCollectionRef.current,
        "collection",
      );
      markWindSceneMutation("arrows.visibility-change", {
        collectionId,
        visible,
      });
    } else {
      recordWindDiagnosticEvent("arrows.visibility-change", {
        collectionId: null,
        visible,
      });
    }
  }, [visible]);

  return null;
}

function collectUniqueCoordinates(
  arrows: ArrowData[],
): Map<string, GeographicCoordinate> {
  const coordinates = new Map<string, GeographicCoordinate>();

  for (const arrow of arrows) {
    for (const coordinate of [...arrow.shaft, ...arrow.arrowhead]) {
      if (
        Number.isFinite(coordinate.longitude) &&
        Number.isFinite(coordinate.latitude)
      ) {
        coordinates.set(coordinateKey(coordinate), coordinate);
      }
    }
  }

  return coordinates;
}

function buildPolylineCollection(
  arrows: ArrowData[],
  heightCache: Map<string, number>,
  heightOffsetM: number,
  lineWidthPx: number,
  gridWidth: number,
  gridHeight: number,
): {
  collection: PolylineCollection;
  stats: {
    renderedArrows: number;
    skippedArrows: number;
    polylineCount: number;
    expectedPolylineCount: number;
    renderedOccupancy: number[][];
    skippedOccupancy: number[][];
  };
} {
  const collection = new PolylineCollection();
  let renderedArrows = 0;
  let skippedArrows = 0;
  const renderedOccupancy = createOccupancyGrid();
  const skippedOccupancy = createOccupancyGrid();

  for (const arrow of arrows) {
    const shaft = coordinatesToCartesian(
      arrow.shaft,
      heightCache,
      heightOffsetM,
    );
    const arrowhead = coordinatesToCartesian(
      arrow.arrowhead,
      heightCache,
      heightOffsetM,
    );
    if (!shaft || !arrowhead) {
      skippedArrows += 1;
      incrementArrowOccupancy(
        skippedOccupancy,
        arrow.sourceIndex,
        gridWidth,
        gridHeight,
      );
      continue;
    }

    collection.add({
      positions: shaft,
      width: lineWidthPx,
      material: Material.fromType("Color", { color: arrow.color }),
    });
    collection.add({
      positions: arrowhead,
      width: lineWidthPx,
      material: Material.fromType("Color", { color: arrow.color }),
    });
    renderedArrows += 1;
    incrementArrowOccupancy(
      renderedOccupancy,
      arrow.sourceIndex,
      gridWidth,
      gridHeight,
    );
  }

  return {
    collection,
    stats: {
      renderedArrows,
      skippedArrows,
      polylineCount: collection.length,
      expectedPolylineCount: arrows.length * 2,
      renderedOccupancy,
      skippedOccupancy,
    },
  };
}

function createOccupancyGrid(): number[][] {
  return Array.from({ length: 4 }, () => Array<number>(4).fill(0));
}

function incrementArrowOccupancy(
  occupancy: number[][],
  sourceIndex: number,
  gridWidth: number,
  gridHeight: number,
): void {
  const row = Math.floor(sourceIndex / gridWidth);
  const col = sourceIndex % gridWidth;
  const rowBand = Math.min(3, Math.floor((row / gridHeight) * 4));
  const colBand = Math.min(3, Math.floor((col / gridWidth) * 4));
  const band = occupancy[rowBand];
  if (band) {
    band[colBand] = (band[colBand] ?? 0) + 1;
  }
}

function coordinatesToCartesian(
  coordinates: GeographicCoordinate[],
  heightCache: Map<string, number>,
  heightOffsetM: number,
): Cartesian3[] | null {
  const positions: Cartesian3[] = [];

  for (const coordinate of coordinates) {
    const terrainHeight = heightCache.get(coordinateKey(coordinate));
    if (
      terrainHeight === undefined ||
      !Number.isFinite(terrainHeight) ||
      !Number.isFinite(heightOffsetM)
    ) {
      return null;
    }
    positions.push(
      Cartesian3.fromDegrees(
        coordinate.longitude,
        coordinate.latitude,
        terrainHeight + heightOffsetM,
      ),
    );
  }

  return positions;
}

function coordinateKey(coordinate: GeographicCoordinate): string {
  return `${coordinate.longitude.toFixed(8)},${coordinate.latitude.toFixed(8)}`;
}

function removeCollection(
  viewer: CesiumViewer,
  collection: PolylineCollection | null,
): boolean {
  if (!collection || viewer.isDestroyed()) return false;
  return viewer.scene.primitives.remove(collection);
}
