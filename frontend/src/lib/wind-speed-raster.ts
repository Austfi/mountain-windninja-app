import type { WindFieldResponse } from "@/api/types";
import { colorForNormalizedSpeed } from "@/lib/wind-arrows";

export const WIND_SPEED_RASTER_ALPHA = 0.5;

export function renderWindSpeedRaster(
  windField: WindFieldResponse,
  alpha = WIND_SPEED_RASTER_ALPHA,
): HTMLCanvasElement | null {
  const { width, height, u, v, speed_min, speed_max } = windField;
  const cellCount = width * height;
  if (
    width <= 0 ||
    height <= 0 ||
    u.length !== cellCount ||
    v.length !== cellCount
  ) {
    return null;
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return null;

  const image = context.createImageData(width, height);
  const pixels = image.data;
  const speedSpan = speed_max - speed_min;
  const alphaByte = Math.round(clampUnit(alpha) * 255);

  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      const cellIndex = row * width + col;
      const uValue = u[cellIndex];
      const vValue = v[cellIndex];
      const pixelIndex = cellIndex * 4;
      if (
        uValue === undefined ||
        vValue === undefined ||
        !Number.isFinite(uValue) ||
        !Number.isFinite(vValue) ||
        (uValue === 0 && vValue === 0)
      ) {
        pixels[pixelIndex + 3] = 0;
        continue;
      }

      const speed = Math.hypot(uValue, vValue);
      const normalizedSpeed =
        speedSpan > 0 ? (speed - speed_min) / speedSpan : 0;
      const color = colorForNormalizedSpeed(normalizedSpeed);
      pixels[pixelIndex] = Math.round(color.red * 255);
      pixels[pixelIndex + 1] = Math.round(color.green * 255);
      pixels[pixelIndex + 2] = Math.round(color.blue * 255);
      pixels[pixelIndex + 3] = alphaByte;
    }
  }

  context.putImageData(image, 0, 0);
  return canvas;
}

function clampUnit(value: number): number {
  return Math.min(1, Math.max(0, value));
}
