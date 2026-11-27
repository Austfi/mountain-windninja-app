import { useEffect, useRef } from "react";
import { WindLayer, type WindData } from "cesium-wind-layer";
import type { Viewer as CesiumViewer } from "cesium";
import type { WindFieldResponse } from "@/api/types";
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
  visible?: boolean;
  particleHeight?: number;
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

export default function WindOverlay({
  viewer,
  windData,
  visible = true,
  particleHeight = 10,
}: WindOverlayProps) {
  const windLayerRef = useRef<WindLayer | null>(null);

  useEffect(() => {
    if (!viewer) return;

    const viewerId = getWindDiagnosticObjectId(viewer, "viewer");
    recordWindDiagnosticEvent("particles.overlay-mount", {
      viewerId,
    });

    return () => {
      if (windLayerRef.current) {
        const layerId = getWindDiagnosticObjectId(
          windLayerRef.current,
          "particle-layer",
        );
        windLayerRef.current.destroy();
        markWindSceneMutation("particles.layer-destroy", {
          viewerId,
          layerId,
          primitiveCount: viewer.isDestroyed()
            ? null
            : viewer.scene.primitives.length,
        });
        updateWindDiagnosticContext({ particleLayer: null });
        windLayerRef.current = null;
      }
      recordWindDiagnosticEvent("particles.overlay-unmount", {
        viewerId,
      });
    };
  }, [viewer]);

  useEffect(() => {
    if (!viewer || !windData) return;

    const data = buildWindData(windData);
    const viewerId = getWindDiagnosticObjectId(viewer, "viewer");

    if (windLayerRef.current) {
      windLayerRef.current.updateWindData(data);
      markWindSceneMutation("particles.layer-update", {
        viewerId,
        layerId: getWindDiagnosticObjectId(
          windLayerRef.current,
          "particle-layer",
        ),
        width: windData.width,
        height: windData.height,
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
    } else {
      windLayerRef.current = new WindLayer(viewer, data, {
        particlesTextureSize: 64,
        particleHeight,
        lineWidth: { min: 2, max: 6 },
        lineLength: { min: 40, max: 200 },
        speedFactor: 1.0,
        dropRate: 0.01,
        dropRateBump: 0.005,
        colors: WIND_COLORS,
        flipY: false,
        useViewerBounds: false,
        dynamic: true,
      });
      markWindSceneMutation("particles.layer-create", {
        viewerId,
        layerId: getWindDiagnosticObjectId(
          windLayerRef.current,
          "particle-layer",
        ),
        width: windData.width,
        height: windData.height,
        particleHeight,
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
    }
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

  return null;
}
