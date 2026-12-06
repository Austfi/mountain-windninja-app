import { z } from "zod";

const arrowVisualizationSettingsSchema = z
  .object({
    visualLiftM: z.number().min(0).max(1_000),
    maximumLengthM: z.number().min(25).max(2_000),
    lineWidthPx: z.number().min(0.5).max(10),
    arrowheadAngleDegrees: z.number().min(5).max(80),
    arrowheadLengthFraction: z.number().min(0.05).max(0.9),
    minimumSpeedMps: z.number().min(0).max(20),
    densityMode: z.enum(["adaptive", "fixed"]),
    fixedGridStep: z.number().int().min(2).max(32),
    adaptiveDensityMultiplier: z.number().int().min(1).max(8),
  })
  .strict();

export const windVisualizationSettingsSchema = z
  .object({
    version: z.literal(1),
    arrows: arrowVisualizationSettingsSchema,
  })
  .strict();

export type ArrowVisualizationSettings = z.infer<
  typeof arrowVisualizationSettingsSchema
>;
export type WindVisualizationSettings = z.infer<
  typeof windVisualizationSettingsSchema
>;

export const WIND_VISUALIZATION_SETTINGS_STORAGE_KEY =
  "mwn.windVisualizationSettings";

const DEFAULT_ARROW_SETTINGS: ArrowVisualizationSettings = {
  visualLiftM: 20,
  maximumLengthM: 350,
  lineWidthPx: 2.5,
  arrowheadAngleDegrees: 25,
  arrowheadLengthFraction: 0.3,
  minimumSpeedMps: 0.1,
  densityMode: "adaptive",
  fixedGridStep: 4,
  adaptiveDensityMultiplier: 1,
};

export function createDefaultWindVisualizationSettings(): WindVisualizationSettings {
  return {
    version: 1,
    arrows: { ...DEFAULT_ARROW_SETTINGS },
  };
}

export function parseWindVisualizationSettingsJson(
  json: string,
): WindVisualizationSettings {
  return windVisualizationSettingsSchema.parse(JSON.parse(json));
}

export function serializeWindVisualizationSettings(
  settings: WindVisualizationSettings,
): string {
  return `${JSON.stringify(settings, null, 2)}\n`;
}

export function loadWindVisualizationSettings(): WindVisualizationSettings {
  try {
    const stored = localStorage.getItem(
      WIND_VISUALIZATION_SETTINGS_STORAGE_KEY,
    );
    if (!stored) {
      return createDefaultWindVisualizationSettings();
    }
    return parseWindVisualizationSettingsJson(stored);
  } catch {
    return createDefaultWindVisualizationSettings();
  }
}

export function saveWindVisualizationSettings(
  settings: WindVisualizationSettings,
): void {
  try {
    const validated = windVisualizationSettingsSchema.parse(settings);
    localStorage.setItem(
      WIND_VISUALIZATION_SETTINGS_STORAGE_KEY,
      serializeWindVisualizationSettings(validated),
    );
  } catch {
    // localStorage can be unavailable in private or restricted browser contexts.
  }
}
