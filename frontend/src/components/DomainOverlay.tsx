import { useMemo } from "react";
import { Entity, PolylineGraphics, RectangleGraphics } from "resium";
import {
  Cartesian3,
  HeightReference,
  Math as CesiumMath,
  Rectangle,
} from "cesium";
import { DOMAIN_FILL_COLOR, DOMAIN_OUTLINE_COLOR } from "@/lib/cesium-utils";

interface DomainOverlayProps {
  rectangle: Rectangle;
}

export default function DomainOverlay({ rectangle }: DomainOverlayProps) {
  const outlinePositions = useMemo(
    () => outlinePositionsForRectangle(rectangle),
    [rectangle],
  );

  return (
    <>
      <Entity>
        <RectangleGraphics
          coordinates={rectangle}
          material={DOMAIN_FILL_COLOR}
          heightReference={HeightReference.CLAMP_TO_GROUND}
        />
      </Entity>
      <Entity>
        <PolylineGraphics
          positions={outlinePositions}
          material={DOMAIN_OUTLINE_COLOR}
          width={2}
          clampToGround
        />
      </Entity>
    </>
  );
}

function outlinePositionsForRectangle(rectangle: Rectangle): Cartesian3[] {
  const west = CesiumMath.toDegrees(rectangle.west);
  const south = CesiumMath.toDegrees(rectangle.south);
  const east = CesiumMath.toDegrees(rectangle.east);
  const north = CesiumMath.toDegrees(rectangle.north);

  return [
    Cartesian3.fromDegrees(west, south),
    Cartesian3.fromDegrees(east, south),
    Cartesian3.fromDegrees(east, north),
    Cartesian3.fromDegrees(west, north),
    Cartesian3.fromDegrees(west, south),
  ];
}
