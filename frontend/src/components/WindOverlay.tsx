import { useEffect, useRef } from "react";
import {
  WindLayer,
  type WindData,
  type WindLayerOptions,
} from "cesium-wind-layer";
import type { Viewer as CesiumViewer } from "cesium";
import type { WindFieldResponse } from "@/api/types";
import type { ParticleVisualizationSettings } from "@/lib/wind-visualization-settings";
import { sampleMostDetailedHeight } from "@/lib/terrain-sample";
import {
  getWindDiagnosticObjectId,
  markWindSceneMutation,
  recordWindDiagnosticEvent,
  updateWindDiagnosticContext,
} from "@/lib/wind-visualization-diagnostics";

const WIND_COLORS = [
  "#3b82f6", // blue (calm)
  "#22d3ee", // cyan
  "#22c55e", // green
  "#eab308", // yellow
  "#f97316", // orange
  "#ef4444", // red (strong)
];

interface WindOverlayProps {
  viewer: CesiumViewer | null;
  windData: WindFieldResponse | null;
  settings: ParticleVisualizationSettings;
  visible?: boolean;
  particleHeight?: number;
}

interface WindLayerListenerHost {
  viewer: CesiumViewer;
  scene: CesiumViewer["scene"];
  updateViewerParameters: () => void;
  setupEventListeners: () => void;
  removeEventListeners: () => void;
  mwnViewerUpdate?: () => void;
}

export default function WindOverlay({
  viewer,
  windData,
  settings,
  visible = true,
  particleHeight = 10,
}: WindOverlayProps) {
  const windLayerRef = useRef<WindLayer | null>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const terrainHeightRef = useRef<number | null>(null);
  const terrainBoundsKeyRef = useRef<string | null>(null);
  const savedPercentageChangedRef = useRef<number | null>(null);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  useEffect(() => {
    if (!viewer) return;

    const viewerId = getWindDiagnosticObjectId(viewer, "viewer");
    recordWindDiagnosticEvent("particles.overlay-mount", {
      viewerId,
    });

    return () => {
      destroyWindLayer(viewer, windLayerRef.current);
      windLayerRef.current = null;
      terrainHeightRef.current = null;
      terrainBoundsKeyRef.current = null;
      if (
        !viewer.isDestroyed() &&
        savedPercentageChangedRef.current !== null
      ) {
        viewer.camera.percentageChanged =
          savedPercentageChangedRef.current;
        savedPercentageChangedRef.current = null;
      }
      recordWindDiagnosticEvent("particles.overlay-unmount", {
        viewerId,
      });
    };
  }, [viewer]);

  useEffect(() => {
    if (!viewer || !windData) return;
    let cancelled = false;
    const data = buildWindData(windData);
    const boundsKey = boundsCacheKey(windData);
    const viewerId = getWindDiagnosticObjectId(viewer, "viewer");

    const publishLayer = (terrainHeight: number) => {
      const currentSettings = settingsRef.current;
      const ellipsoidHeight =
        terrainHeight + particleHeight + currentSettings.visualLiftM;
      const options = buildParticleLayerOptions(
        currentSettings,
        ellipsoidHeight,
      );
      if (windLayerRef.current) {
        windLayerRef.current.updateWindData(data);
        windLayerRef.current.updateOptions(options);
        markWindSceneMutation("particles.layer-update", {
          viewerId,
          layerId: getWindDiagnosticObjectId(
            windLayerRef.current,
            "particle-layer",
          ),
          width: windData.width,
          height: windData.height,
          particleHeight: ellipsoidHeight,
          primitiveCount: viewer.scene.primitives.length,
        });
        updateWindDiagnosticContext({
          particleLayer: {
            layerId: getWindDiagnosticObjectId(
              windLayerRef.current,
              "particle-layer",
            ),
            width: windData.width,
            height: windData.height,
          },
        });
        return;
      }

      savedPercentageChangedRef.current =
        viewer.camera.percentageChanged;
      const windLayer = new WindLayer(viewer, data, options);
      windLayer.show = visibleRef.current;
      windLayerRef.current = windLayer;
      markWindSceneMutation("particles.layer-create", {
        viewerId,
        layerId: getWindDiagnosticObjectId(
          windLayerRef.current,
          "particle-layer",
        ),
        width: windData.width,
        height: windData.height,
        particleHeight: ellipsoidHeight,
        primitiveCount: viewer.scene.primitives.length,
      });
      updateWindDiagnosticContext({
        particleLayer: {
          layerId: getWindDiagnosticObjectId(
            windLayerRef.current,
            "particle-layer",
          ),
          width: windData.width,
          height: windData.height,
        },
      });
    };

    if (
      terrainHeightRef.current !== null &&
      terrainBoundsKeyRef.current === boundsKey
    ) {
      publishLayer(terrainHeightRef.current);
      return;
    }

    void (async () => {
      const terrainHeight = await sampleMostDetailedHeight(
        viewer.terrainProvider,
        (windData.bounds.west + windData.bounds.east) / 2,
        (windData.bounds.south + windData.bounds.north) / 2,
      );
      if (cancelled || viewer.isDestroyed()) return;
      if (terrainHeight === null) {
        recordWindDiagnosticEvent("particles.terrain-unavailable", {
          viewerId,
        });
        return;
      }
      terrainHeightRef.current = terrainHeight;
      terrainBoundsKeyRef.current = boundsKey;
      publishLayer(terrainHeight);
    })();

    return () => {
      cancelled = true;
    };
  }, [viewer, windData, particleHeight]);

  useEffect(() => {
    if (windLayerRef.current) {
      windLayerRef.current.show = visible;
      markWindSceneMutation("particles.visibility-change", {
        layerId: getWindDiagnosticObjectId(
          windLayerRef.current,
          "particle-layer",
        ),
        visible,
      });
      updateWindDiagnosticContext({
        particleLayer: {
          layerId: getWindDiagnosticObjectId(
            windLayerRef.current,
            "particle-layer",
          ),
          visible,
        },
      });
    } else {
      recordWindDiagnosticEvent("particles.visibility-change", {
        layerId: null,
        visible,
      });
    }
  }, [visible]);

  useEffect(() => {
    const windLayer = windLayerRef.current;
    const terrainHeight = terrainHeightRef.current;
    if (!windLayer || terrainHeight === null) return;
    const ellipsoidHeight =
      terrainHeight + particleHeight + settings.visualLiftM;
    windLayer.updateOptions(
      buildParticleLayerOptions(settings, ellipsoidHeight),
    );
  }, [particleHeight, settings]);

  return null;
}

function buildParticleLayerOptions(
  settings: ParticleVisualizationSettings,
  ellipsoidHeight: number,
): Partial<WindLayerOptions> {
  return {
    particlesTextureSize: settings.particlesTextureSize,
    particleHeight: ellipsoidHeight,
    lineWidth: {
      min: settings.lineWidthMinPx,
      max: settings.lineWidthMaxPx,
    },
    lineLength: {
      min: settings.lineLengthMin,
      max: settings.lineLengthMax,
    },
    speedFactor: settings.speedFactor,
    dropRate: settings.dropRate,
    dropRateBump: settings.dropRateBump,
    colors: WIND_COLORS,
    flipY: false,
    useViewerBounds: false,
    dynamic: true,
  };
}

function buildWindData(response: WindFieldResponse): WindData {
  return {
    u: {
      array: new Float32Array(response.u),
      min: undefined,
      max: undefined,
    },
    v: {
      array: new Float32Array(response.v),
      min: undefined,
      max: undefined,
    },
    width: response.width,
    height: response.height,
    bounds: response.bounds,
  };
}

function boundsCacheKey(response: WindFieldResponse): string {
  const { west, south, east, north } = response.bounds;
  return `${west},${south},${east},${north}`;
}

function destroyWindLayer(
  viewer: CesiumViewer,
  windLayer: WindLayer | null,
): void {
  if (!windLayer) return;
  const viewerId = getWindDiagnosticObjectId(viewer, "viewer");
  const layerId = getWindDiagnosticObjectId(windLayer, "particle-layer");
  windLayer.destroy();
  markWindSceneMutation("particles.layer-destroy", {
    viewerId,
    layerId,
    primitiveCount: viewer.isDestroyed()
      ? null
      : viewer.scene.primitives.length,
  });
  updateWindDiagnosticContext({ particleLayer: null });
}

function patchedSetupListeners(this: WindLayerListenerHost): void {
  const update = this.updateViewerParameters.bind(this);
  this.mwnViewerUpdate = update;
  this.viewer.camera.percentageChanged = 0.01;
  this.viewer.camera.changed.addEventListener(update);
  this.scene.morphComplete.addEventListener(update);
  window.addEventListener("resize", update);
}

function patchedRemoveListeners(this: WindLayerListenerHost): void {
  const update = this.mwnViewerUpdate;
  if (!update) return;
  this.viewer.camera.changed.removeEventListener(update);
  this.scene.morphComplete.removeEventListener(update);
  window.removeEventListener("resize", update);
  this.mwnViewerUpdate = undefined;
}

function installWindLayerListenerPatch(): void {
  const prototype = WindLayer.prototype as unknown as WindLayerListenerHost;
  if (prototype.setupEventListeners === patchedSetupListeners) return;
  prototype.setupEventListeners = patchedSetupListeners;
  prototype.removeEventListeners = patchedRemoveListeners;
}

installWindLayerListenerPatch();
