import { useEffect } from "react";
import {
  ClassificationType,
  ImageMaterialProperty,
  Rectangle,
  type Viewer as CesiumViewer,
} from "cesium";
import type { WindFieldResponse } from "@/api/types";
import { renderWindSpeedRaster } from "@/lib/wind-speed-raster";

interface WindSpeedRasterProps {
  viewer: CesiumViewer | null;
  windData: WindFieldResponse | null;
  visible?: boolean;
}

export default function WindSpeedRaster({
  viewer,
  windData,
  visible = true,
}: WindSpeedRasterProps) {
  useEffect(() => {
    if (!viewer || viewer.isDestroyed() || !windData || !visible) return;

    const canvas = renderWindSpeedRaster(windData);
    if (!canvas) return;

    const entity = viewer.entities.add({
      rectangle: {
        coordinates: Rectangle.fromDegrees(
          windData.bounds.west,
          windData.bounds.south,
          windData.bounds.east,
          windData.bounds.north,
        ),
        material: new ImageMaterialProperty({
          image: canvas,
          transparent: true,
        }),
        classificationType: ClassificationType.TERRAIN,
        zIndex: 1,
      },
    });
    return () => {
      if (!viewer.isDestroyed()) {
        viewer.entities.remove(entity);
      }
    };
  }, [viewer, windData, visible]);

  return null;
}
