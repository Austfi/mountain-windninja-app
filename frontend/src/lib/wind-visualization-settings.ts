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

export const PARTICLE_CONTROL_MIN = 1;
export const PARTICLE_CONTROL_MAX = 16;

const particleControlSchema = z
  .number()
  .int()
  .min(PARTICLE_CONTROL_MIN)
  .max(PARTICLE_CONTROL_MAX);

const PARTICLE_CONTROL_SCALE = {
  speed: 1 / 1024,
  trailWidth: 0.05,
  trailLength: 0.5,
  dropRate: 0.01 / 8,
  slowDrop: 0.005 / 8,
  particleAmount: 8,
};

const DEFAULT_PARTICLE_SETTINGS = {
  visualLiftM: 0,
  speed: 16,
  trailWidthMin: 4,
  trailWidthMax: 10,
  trailLengthMin: 2,
  trailLengthMax: 2,
  dropRate: 8,
  slowDrop: 8,
  particleAmount: 16,
};

const particleVisualizationSettingsSchema = z
  .object({
    visualLiftM: z.number().min(0).max(1_000),
    speed: particleControlSchema,
    trailWidthMin: particleControlSchema,
    trailWidthMax: particleControlSchema,
    trailLengthMin: particleControlSchema,
    trailLengthMax: particleControlSchema,
    dropRate: particleControlSchema,
    slowDrop: particleControlSchema,
    particleAmount: particleControlSchema,
  })
  .strict();

export const windVisualizationSettingsSchema = z
  .object({
    version: z.literal(1),
    arrows: arrowVisualizationSettingsSchema,
    particles: particleVisualizationSettingsSchema.default(() => ({
      ...DEFAULT_PARTICLE_SETTINGS,
    })),
  })
  .strict()
  .refine(
    (settings) =>
      settings.particles.trailWidthMin <=
        settings.particles.trailWidthMax &&
      settings.particles.trailLengthMin <=
        settings.particles.trailLengthMax,
    "Minimum trail size must not exceed its maximum",
  );

export type ArrowVisualizationSettings = z.infer<
  typeof arrowVisualizationSettingsSchema
>;
export type ParticleVisualizationSettings = z.infer<
  typeof particleVisualizationSettingsSchema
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

export interface WindLayerParticleValues {
  particlesTextureSize: number;
  lineWidth: { min: number; max: number };
  lineLength: { min: number; max: number };
  speedFactor: number;
  dropRate: number;
  dropRateBump: number;
}

export function toWindLayerParticleValues(
  settings: ParticleVisualizationSettings,
): WindLayerParticleValues {
  const scale = PARTICLE_CONTROL_SCALE;
  return {
    particlesTextureSize: settings.particleAmount * scale.particleAmount,
    lineWidth: {
      min: settings.trailWidthMin * scale.trailWidth,
      max: settings.trailWidthMax * scale.trailWidth,
    },
    lineLength: {
      min: settings.trailLengthMin * scale.trailLength,
      max: settings.trailLengthMax * scale.trailLength,
    },
    speedFactor: settings.speed * scale.speed,
    dropRate: settings.dropRate * scale.dropRate,
    dropRateBump: settings.slowDrop * scale.slowDrop,
  };
}

export function createDefaultWindVisualizationSettings(): WindVisualizationSettings {
  return {
    version: 1,
    arrows: { ...DEFAULT_ARROW_SETTINGS },
    particles: { ...DEFAULT_PARTICLE_SETTINGS },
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
    return parseStoredWindVisualizationSettings(stored);
  } catch {
    return createDefaultWindVisualizationSettings();
  }
}

function parseStoredWindVisualizationSettings(
  json: string,
): WindVisualizationSettings {
  const raw: unknown = JSON.parse(json);
  const parsed = windVisualizationSettingsSchema.safeParse(raw);
  if (parsed.success) return parsed.data;

  const defaults = createDefaultWindVisualizationSettings();
  if (typeof raw !== "object" || raw === null || !("arrows" in raw)) {
    return defaults;
  }
  const arrows = arrowVisualizationSettingsSchema.safeParse(raw.arrows);
  if (!arrows.success) return defaults;
  return {
    ...defaults,
    arrows: arrows.data,
  };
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
