import { Color, Math as CesiumMath } from "cesium";
import type { WindFieldResponse } from "@/api/types";
import type { ArrowVisualizationSettings } from "@/lib/wind-visualization-settings";

export interface GeographicCoordinate {
  longitude: number;
  latitude: number;
}

export interface ArrowData {
  sourceIndex: number;
  shaft: [GeographicCoordinate, GeographicCoordinate];
  arrowhead: [
    GeographicCoordinate,
    GeographicCoordinate,
    GeographicCoordinate,
  ];
  speed: number;
  color: Color;
}

export interface ArrowBuildStats {
  totalGridCells: number;
  sampledCandidates: number;
  invalidVectors: number;
  belowMinimumSpeed: number;
  producedArrows: number;
  occupancy: number[][];
}

export interface ArrowBuildResult {
  arrows: ArrowData[];
  stats: ArrowBuildStats;
}

const SPEED_COLORS: [number, Color][] = [
  [0.0, Color.fromCssColorString("#3b82f6")],
  [0.2, Color.fromCssColorString("#22d3ee")],
  [0.4, Color.fromCssColorString("#22c55e")],
  [0.6, Color.fromCssColorString("#eab308")],
  [0.8, Color.fromCssColorString("#f97316")],
  [1.0, Color.fromCssColorString("#ef4444")],
];

export function colorForNormalizedSpeed(t: number): Color {
  const clamped = Math.max(0, Math.min(1, t));

  for (let i = 1; i < SPEED_COLORS.length; i++) {
    const currentStop = SPEED_COLORS[i];
    const previousStop = SPEED_COLORS[i - 1];
    if (!currentStop || !previousStop) continue;

    const [threshold, color] = currentStop;
    const [prevThreshold, prevColor] = previousStop;
    if (clamped <= threshold) {
      const localT = (clamped - prevThreshold) / (threshold - prevThreshold);
      return Color.lerp(prevColor, color, localT, new Color());
    }
  }
  return Color.fromCssColorString("#ef4444");
}

export function computeSubsampleStep(
  cameraAltitude: number,
  settings: ArrowVisualizationSettings,
): number {
  if (settings.densityMode === "fixed") {
    return settings.fixedGridStep;
  }

  let baseStep = 1;
  if (cameraAltitude > 25_000) {
    baseStep = 8;
  } else if (cameraAltitude > 15_000) {
    baseStep = 4;
  } else if (cameraAltitude > 10_000) {
    baseStep = 3;
  } else if (cameraAltitude > 5_000) {
    baseStep = 2;
  }

  const spacing = settings.adaptiveDensityMultiplier / 4;
  return Math.min(32, Math.max(2, Math.round(baseStep * spacing)));
}

export function buildArrowsFromWindField(
  windData: WindFieldResponse,
  step: number,
  settings: ArrowVisualizationSettings,
): ArrowBuildResult {
  const { u, v, width, height, bounds, speed_max } = windData;

  const lonSpan = bounds.east - bounds.west;
  const latSpan = bounds.north - bounds.south;
  const cellLonSize = lonSpan / width;
  const cellLatSize = latSpan / height;

  const effectiveMax = speed_max > 0 ? speed_max : 1;
  const arrows: ArrowData[] = [];
  const occupancy = Array.from({ length: 4 }, () =>
    Array<number>(4).fill(0),
  );
  let sampledCandidates = 0;
  let invalidVectors = 0;
  let belowMinimumSpeed = 0;

  for (let row = 0; row < height; row += step) {
    for (let col = 0; col < width; col += step) {
      sampledCandidates += 1;
      const idx = row * width + col;
      const uVal = u[idx];
      const vVal = v[idx];
      if (
        uVal === undefined ||
        vVal === undefined ||
        !Number.isFinite(uVal) ||
        !Number.isFinite(vVal)
      ) {
        invalidVectors += 1;
        continue;
      }

      const speed = Math.sqrt(uVal * uVal + vVal * vVal);
      if (speed < settings.minimumSpeedMps) {
        belowMinimumSpeed += 1;
        continue;
      }

      const normalizedSpeed = Math.min(1, speed / effectiveMax);

      const start: GeographicCoordinate = {
        longitude: bounds.west + (col + 0.5) * cellLonSize,
        latitude: bounds.north - (row + 0.5) * cellLatSize,
      };

      const direction = Math.atan2(uVal, vVal);
      const arrowLengthM = settings.maximumLengthM * normalizedSpeed;
      const end = offsetCoordinate(
        start,
        arrowLengthM * Math.sin(direction),
        arrowLengthM * Math.cos(direction),
      );

      arrows.push({
        sourceIndex: idx,
        shaft: [start, end],
        arrowhead: buildArrowheadCoordinates(
          end,
          direction,
          arrowLengthM,
          settings,
        ),
        speed,
        color: colorForNormalizedSpeed(normalizedSpeed),
      });
      incrementOccupancy(occupancy, row, col, height, width);
    }
  }

  return {
    arrows,
    stats: {
      totalGridCells: width * height,
      sampledCandidates,
      invalidVectors,
      belowMinimumSpeed,
      producedArrows: arrows.length,
      occupancy,
    },
  };
}

function incrementOccupancy(
  occupancy: number[][],
  row: number,
  col: number,
  height: number,
  width: number,
): void {
  const rowBand = Math.min(3, Math.floor((row / height) * 4));
  const colBand = Math.min(3, Math.floor((col / width) * 4));
  const band = occupancy[rowBand];
  if (band) {
    band[colBand] = (band[colBand] ?? 0) + 1;
  }
}

function buildArrowheadCoordinates(
  end: GeographicCoordinate,
  direction: number,
  arrowLengthM: number,
  settings: ArrowVisualizationSettings,
): [GeographicCoordinate, GeographicCoordinate, GeographicCoordinate] {
  const headLengthM = arrowLengthM * settings.arrowheadLengthFraction;
  const headAngle = CesiumMath.toRadians(settings.arrowheadAngleDegrees);
  const leftDirection = direction + Math.PI - headAngle;
  const rightDirection = direction + Math.PI + headAngle;

  const left = offsetCoordinate(
    end,
    headLengthM * Math.sin(leftDirection),
    headLengthM * Math.cos(leftDirection),
  );
  const right = offsetCoordinate(
    end,
    headLengthM * Math.sin(rightDirection),
    headLengthM * Math.cos(rightDirection),
  );
  return [
    left,
    end,
    right,
  ];
}

function offsetCoordinate(
  origin: GeographicCoordinate,
  eastM: number,
  northM: number,
): GeographicCoordinate {
  const metresPerDegreeLatitude = 111_320;
  const metresPerDegreeLongitude =
    metresPerDegreeLatitude *
    Math.cos(CesiumMath.toRadians(origin.latitude));

  return {
    longitude: origin.longitude + eastM / metresPerDegreeLongitude,
    latitude: origin.latitude + northM / metresPerDegreeLatitude,
  };
}
