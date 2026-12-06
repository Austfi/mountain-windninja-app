import {
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Camera as CameraIcon,
  Copy,
  RotateCcw,
  SlidersHorizontal,
} from "lucide-react";
import { toast } from "sonner";
import {
  Cartesian3,
  Math as CesiumMath,
  type Viewer as CesiumViewer,
} from "cesium";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  createDefaultWindVisualizationSettings,
  parseWindVisualizationSettingsJson,
  serializeWindVisualizationSettings,
  windVisualizationSettingsSchema,
  type ArrowVisualizationSettings,
  type ParticleVisualizationSettings,
  type WindVisualizationSettings,
} from "@/lib/wind-visualization-settings";
import {
  getWindDiagnosticStatus,
  markWindSceneMutation,
  recordWindDiagnosticEvent,
  subscribeWindDiagnostics,
} from "@/lib/wind-visualization-diagnostics";
import { sampleMostDetailedHeight } from "@/lib/terrain-sample";

interface WindVisualizationTuningPanelProps {
  mode: "arrows" | "particles";
  settings: WindVisualizationSettings;
  onChange: (
    settings: WindVisualizationSettings,
    interaction: WindSettingsInteraction,
  ) => void;
  viewer: CesiumViewer | null;
  centerLatitude: number;
  centerLongitude: number;
  onResetDiagnosticBaseline: () => void;
}

export interface WindSettingsInteraction {
  source: "slider" | "number" | "select" | "reset" | "json";
  key?: keyof ArrowVisualizationSettings | keyof ParticleVisualizationSettings;
  value?: unknown;
}

type NumericArrowSetting = Exclude<
  keyof ArrowVisualizationSettings,
  "densityMode"
>;

type NumericParticleSetting = keyof ParticleVisualizationSettings;

const METERS_PER_DEGREE_LATITUDE = 111_320;
const LOW_CLEARANCE_M = 400;
const LOW_SOUTH_OFFSET_M = 2_000;
const OBLIQUE_SOUTH_OFFSET_M = 6_000;

interface CameraPreset {
  id: string;
  accessibleName: string;
  label: string;
  altitude: number;
  headingDegrees: number;
  pitchDegrees: number;
  southOffsetM: number;
  heightAboveTerrainM: number | null;
}

const CAMERA_PRESETS: CameraPreset[] = [
  cameraPreset("overhead", "Camera: overhead", "Overhead", 30_000, -90),
  cameraPreset("oblique", "Camera: oblique", "Oblique", 12_000, -45, {
    southOffsetM: OBLIQUE_SOUTH_OFFSET_M,
    heightAboveTerrainM: null,
  }),
  cameraPreset("low", "Camera: low", "Low", 0, -15, {
    southOffsetM: LOW_SOUTH_OFFSET_M,
    heightAboveTerrainM: LOW_CLEARANCE_M,
  }),
  cameraPreset(
    "reset-baseline",
    "Camera: reset baseline",
    "Reset camera",
    30_000,
    -90,
  ),
  cameraPreset(
    "below-5-km",
    "Camera: altitude below 5 km",
    "Below 5 km",
    4_900,
    -90,
  ),
  cameraPreset(
    "above-5-km",
    "Camera: altitude above 5 km",
    "Above 5 km",
    5_100,
    -90,
  ),
  cameraPreset(
    "below-10-km",
    "Camera: altitude below 10 km",
    "Below 10 km",
    9_900,
    -90,
  ),
  cameraPreset(
    "above-10-km",
    "Camera: altitude above 10 km",
    "Above 10 km",
    10_100,
    -90,
  ),
  cameraPreset(
    "below-15-km",
    "Camera: altitude below 15 km",
    "Below 15 km",
    14_900,
    -90,
  ),
  cameraPreset(
    "above-15-km",
    "Camera: altitude above 15 km",
    "Above 15 km",
    15_100,
    -90,
  ),
  cameraPreset(
    "below-25-km",
    "Camera: altitude below 25 km",
    "Below 25 km",
    24_900,
    -90,
  ),
  cameraPreset(
    "above-25-km",
    "Camera: altitude above 25 km",
    "Above 25 km",
    25_100,
    -90,
  ),
];

export default function WindVisualizationTuningPanel({
  mode,
  settings,
  onChange,
  viewer,
  centerLatitude,
  centerLongitude,
  onResetDiagnosticBaseline,
}: WindVisualizationTuningPanelProps) {
  const [jsonDraft, setJsonDraft] = useState(() =>
    serializeWindVisualizationSettings(settings),
  );
  const diagnosticStatus = useSyncExternalStore(
    subscribeWindDiagnostics,
    getWindDiagnosticStatus,
    getWindDiagnosticStatus,
  );

  useEffect(() => {
    setJsonDraft(serializeWindVisualizationSettings(settings));
  }, [settings]);

  const updateNumber = (
    key: NumericArrowSetting,
    value: number,
    source: "slider" | "number",
  ): boolean => {
    const candidate = {
      ...settings,
      arrows: {
        ...settings.arrows,
        [key]: value,
      },
    };
    const result = windVisualizationSettingsSchema.safeParse(candidate);
    if (!result.success) return false;
    onChange(result.data, { source, key, value });
    return true;
  };

  const updateParticleNumber = (
    key: NumericParticleSetting,
    value: number,
    source: "slider" | "number",
  ): boolean => {
    const candidate = {
      ...settings,
      particles: {
        ...settings.particles,
        [key]: value,
      },
    };
    const result = windVisualizationSettingsSchema.safeParse(candidate);
    if (!result.success) return false;
    onChange(result.data, { source, key, value });
    return true;
  };

  const updateDensityMode = (
    densityMode: ArrowVisualizationSettings["densityMode"],
  ) => {
    onChange(
      {
        ...settings,
        arrows: {
          ...settings.arrows,
          densityMode,
        },
      },
      {
        source: "select",
        key: "densityMode",
        value: densityMode,
      },
    );
  };

  const copyJson = async () => {
    const serialized = serializeWindVisualizationSettings(settings);
    recordWindDiagnosticEvent("ui.copy-settings-json");
    try {
      await navigator.clipboard.writeText(serialized);
      recordWindDiagnosticEvent("ui.copy-settings-json-complete");
      toast.success("Visualization settings copied");
    } catch {
      recordWindDiagnosticEvent("ui.copy-settings-json-error");
      toast.error("Clipboard access was denied");
    }
  };

  const applyJson = () => {
    try {
      const parsed = parseWindVisualizationSettingsJson(jsonDraft);
      onChange(parsed, {
        source: "json",
        value: parsed,
      });
      toast.success("Visualization settings applied");
    } catch {
      recordWindDiagnosticEvent("ui.apply-settings-json-rejected");
      toast.error("JSON does not match the visualization settings schema");
    }
  };

  const captureSettings = async () => {
    recordWindDiagnosticEvent("ui.capture-settings");
    try {
      const response = await fetch("/__mwn/wind-settings-snapshots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: serializeWindVisualizationSettings(settings),
      });
      if (!response.ok) {
        throw new Error(`Capture failed with status ${response.status}`);
      }
      const result = (await response.json()) as { filename: string };
      recordWindDiagnosticEvent("ui.capture-settings-complete", {
        filename: result.filename,
      });
      toast.success(`Saved ${result.filename}`);
    } catch (error) {
      recordWindDiagnosticEvent("ui.capture-settings-error", {
        error: String(error),
      });
      toast.error("Could not capture visualization settings");
    }
  };

  const applyCameraPreset = (preset: CameraPreset) => {
    if (!viewer) {
      toast.error("Cesium viewer is not ready");
      return;
    }
    if (preset.southOffsetM === 0) {
      placeCamera(
        viewer,
        centerLongitude,
        centerLatitude,
        preset.altitude,
        preset.pitchDegrees,
        preset.id,
      );
      return;
    }
    void placeCameraRelativeToTerrain(
      viewer,
      preset,
      centerLongitude,
      centerLatitude,
    );
  };

  const resetDiagnosticBaseline = () => {
    recordWindDiagnosticEvent("harness-reset", {
      action: "diagnostic-baseline",
    });
    onResetDiagnosticBaseline();
    const baselinePreset = CAMERA_PRESETS.find(
      (preset) => preset.id === "reset-baseline",
    );
    if (baselinePreset) {
      applyCameraPreset(baselinePreset);
    }
  };

  return (
    <Popover
      onOpenChange={(open) => {
        recordWindDiagnosticEvent("ui.tuning-popover-change", {
          open,
        });
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="gap-1.5 bg-background/90 backdrop-blur-sm"
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
          Tune
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="max-h-[80vh] w-[420px] overflow-y-auto"
      >
        <div className="space-y-4">
          <div>
            <h3 className="text-sm font-semibold">
              {mode === "arrows" ? "Arrow tuning" : "Particle tuning"}
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              Changes apply immediately and persist in this browser.
            </p>
          </div>

          {mode === "arrows" ? (
            <ArrowTuningControls
              settings={settings}
              updateNumber={updateNumber}
              updateDensityMode={updateDensityMode}
            />
          ) : (
            <ParticleTuningControls
              settings={settings}
              updateNumber={updateParticleNumber}
            />
          )}

          <Separator />

          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => {
                const defaults = createDefaultWindVisualizationSettings();
                onChange(
                  mode === "arrows"
                    ? { ...settings, arrows: defaults.arrows }
                    : { ...settings, particles: defaults.particles },
                  { source: "reset" },
                );
              }}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => void copyJson()}
            >
              <Copy className="h-3.5 w-3.5" />
              Copy JSON
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => void captureSettings()}
            >
              <CameraIcon className="h-3.5 w-3.5" />
              Capture
            </Button>
          </div>

          <div className="space-y-2">
            <Label htmlFor="wind-settings-json">JSON preset</Label>
            <textarea
              id="wind-settings-json"
              className="min-h-48 w-full rounded-md border bg-background px-3 py-2 font-mono text-xs"
              value={jsonDraft}
              onChange={(event) => setJsonDraft(event.target.value)}
            />
            <Button size="sm" onClick={applyJson}>
              Apply JSON
            </Button>
          </div>

          <Separator />

          <div className="space-y-3">
            <div>
              <h3 className="text-sm font-semibold">Diagnostics</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                Development-only trace state for repeatable interaction tests.
              </p>
            </div>

            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-xs">
              <dt className="text-muted-foreground">Case</dt>
              <dd>{diagnosticStatus.currentCaseId ?? "none"}</dd>
              <dt className="text-muted-foreground">Rebuilds</dt>
              <dd>{diagnosticStatus.activeRebuilds}</dd>
              <dt className="text-muted-foreground">Generation</dt>
              <dd>{diagnosticStatus.latestGeneration ?? "none"}</dd>
              <dt className="text-muted-foreground">Collection</dt>
              <dd>{diagnosticStatus.latestCollectionId ?? "none"}</dd>
              <dt className="text-muted-foreground">Terrain tiles</dt>
              <dd>{diagnosticStatus.tileLoadCount}</dd>
              <dt className="text-muted-foreground">Scene</dt>
              <dd>
                {diagnosticStatus.sceneStable ? "stable" : "unstable"}
              </dd>
            </dl>

            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  window.__MWN_WIND_DIAGNOSTICS__?.clear();
                }}
              >
                Clear diagnostics
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  const diagnostics =
                    window.__MWN_WIND_DIAGNOSTICS__;
                  if (!diagnostics) return;
                  void diagnostics
                    .copy()
                    .then(() => toast.success("Diagnostics copied"))
                    .catch(() =>
                      toast.error("Could not copy diagnostics"),
                    );
                }}
              >
                Copy diagnostics
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={resetDiagnosticBaseline}
              >
                Reset diagnostic baseline
              </Button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {CAMERA_PRESETS.map((preset) => (
                <Button
                  key={preset.id}
                  variant="outline"
                  size="sm"
                  className="h-auto whitespace-normal text-xs"
                  aria-label={preset.accessibleName}
                  onClick={() => applyCameraPreset(preset)}
                >
                  {preset.label}
                </Button>
              ))}
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

interface ArrowTuningControlsProps {
  settings: WindVisualizationSettings;
  updateNumber: (
    key: NumericArrowSetting,
    value: number,
    source: "slider" | "number",
  ) => boolean;
  updateDensityMode: (
    densityMode: ArrowVisualizationSettings["densityMode"],
  ) => void;
}

function ArrowTuningControls({
  settings,
  updateNumber,
  updateDensityMode,
}: ArrowTuningControlsProps) {
  return (
    <>
      <NumberControl
        id="visual-lift"
        label="Visual lift above wind height"
        suffix="m"
        help="Increase if arrows clip into terrain; reduce if they float too high."
        value={settings.arrows.visualLiftM}
        min={0}
        max={1_000}
        step={5}
        onChange={(value, source) =>
          updateNumber("visualLiftM", value, source)
        }
      />
      <NumberControl
        id="maximum-length"
        label="Maximum arrow length"
        suffix="m"
        help="Reduce when arrows overlap; increase when direction is hard to read."
        value={settings.arrows.maximumLengthM}
        min={25}
        max={2_000}
        step={25}
        onChange={(value, source) =>
          updateNumber("maximumLengthM", value, source)
        }
      />
      <NumberControl
        id="line-width"
        label="Shaft width"
        suffix="px"
        help="Increase for visibility; reduce when dense arrows merge together."
        value={settings.arrows.lineWidthPx}
        min={0.5}
        max={10}
        step={0.5}
        onChange={(value, source) =>
          updateNumber("lineWidthPx", value, source)
        }
      />
      <NumberControl
        id="arrowhead-angle"
        label="Arrowhead angle"
        suffix="°"
        help="Increase for a wider head; reduce for a sharper head."
        value={settings.arrows.arrowheadAngleDegrees}
        min={5}
        max={80}
        step={1}
        onChange={(value, source) =>
          updateNumber("arrowheadAngleDegrees", value, source)
        }
      />
      <NumberControl
        id="arrowhead-fraction"
        label="Arrowhead length"
        suffix="of shaft"
        help="Increase to emphasize direction; reduce to leave more visible shaft."
        value={settings.arrows.arrowheadLengthFraction}
        min={0.05}
        max={0.9}
        step={0.05}
        onChange={(value, source) =>
          updateNumber("arrowheadLengthFraction", value, source)
        }
      />
      <NumberControl
        id="minimum-speed"
        label="Minimum displayed speed"
        suffix="m/s"
        help="Increase to hide calm vectors and reduce clutter."
        value={settings.arrows.minimumSpeedMps}
        min={0}
        max={20}
        step={0.1}
        onChange={(value, source) =>
          updateNumber("minimumSpeedMps", value, source)
        }
      />

      <div className="space-y-1.5">
        <Label>Density mode</Label>
        <Select
          value={settings.arrows.densityMode}
          onValueChange={(value) =>
            updateDensityMode(
              value as ArrowVisualizationSettings["densityMode"],
            )
          }
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="adaptive">Adaptive to camera</SelectItem>
            <SelectItem value="fixed">Fixed grid step</SelectItem>
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          Adaptive changes density with zoom. Fixed keeps comparisons stable.
        </p>
      </div>

      {settings.arrows.densityMode === "fixed" ? (
        <NumberControl
          id="fixed-grid-step"
          label="Fixed grid step"
          suffix="cells"
          help="Higher values render fewer arrows."
          value={settings.arrows.fixedGridStep}
          min={2}
          max={32}
          step={1}
          onChange={(value, source) =>
            updateNumber("fixedGridStep", value, source)
          }
        />
      ) : (
        <NumberControl
          id="density-multiplier"
          label="Adaptive spacing multiplier"
          suffix="×"
          help="Higher values reduce arrows at every zoom level."
          value={settings.arrows.adaptiveDensityMultiplier}
          min={1}
          max={8}
          step={1}
          onChange={(value, source) =>
            updateNumber("adaptiveDensityMultiplier", value, source)
          }
        />
      )}
    </>
  );
}

interface ParticleTuningControlsProps {
  settings: WindVisualizationSettings;
  updateNumber: (
    key: NumericParticleSetting,
    value: number,
    source: "slider" | "number",
  ) => boolean;
}

function ParticleTuningControls({
  settings,
  updateNumber,
}: ParticleTuningControlsProps) {
  const particles = settings.particles;
  return (
    <>
      <NumberControl
        id="particle-visual-lift"
        label="Visual lift above wind height"
        suffix="m"
        help="Increase if particles clip into terrain; reduce if they float too high."
        value={particles.visualLiftM}
        min={0}
        max={1_000}
        step={5}
        onChange={(value, source) =>
          updateNumber("visualLiftM", value, source)
        }
      />
      <NumberControl
        id="particle-speed"
        label="Animation speed"
        suffix="×"
        help="Increase to move particles faster; reduce to make direction easier to follow."
        value={particles.speedFactor}
        min={0.1}
        max={8}
        step={0.1}
        onChange={(value, source) =>
          updateNumber("speedFactor", value, source)
        }
      />
      <NumberControl
        id="particle-width-min"
        label="Minimum trail width"
        suffix="px"
        help="Width used for the calmest wind. Keep this at or below the maximum width."
        value={particles.lineWidthMinPx}
        min={0.5}
        max={20}
        step={0.5}
        onChange={(value, source) =>
          updateNumber("lineWidthMinPx", value, source)
        }
      />
      <NumberControl
        id="particle-width-max"
        label="Maximum trail width"
        suffix="px"
        help="Width used for the strongest wind. Keep this at or above the minimum width."
        value={particles.lineWidthMaxPx}
        min={0.5}
        max={20}
        step={0.5}
        onChange={(value, source) =>
          updateNumber("lineWidthMaxPx", value, source)
        }
      />
      <NumberControl
        id="particle-length-min"
        label="Minimum trail length"
        suffix="px"
        help="Length used for the calmest wind. Keep this at or below the maximum length."
        value={particles.lineLengthMin}
        min={5}
        max={500}
        step={5}
        onChange={(value, source) =>
          updateNumber("lineLengthMin", value, source)
        }
      />
      <NumberControl
        id="particle-length-max"
        label="Maximum trail length"
        suffix="px"
        help="Length used for the strongest wind. Keep this at or above the minimum length."
        value={particles.lineLengthMax}
        min={5}
        max={500}
        step={5}
        onChange={(value, source) =>
          updateNumber("lineLengthMax", value, source)
        }
      />
      <NumberControl
        id="particle-drop-rate"
        label="Drop rate"
        suffix="rate"
        help="Increase to shorten trails; reduce to keep particles alive longer."
        value={particles.dropRate}
        min={0}
        max={0.1}
        step={0.001}
        onChange={(value, source) => updateNumber("dropRate", value, source)}
      />
      <NumberControl
        id="particle-drop-bump"
        label="Slow-particle drop bump"
        suffix="rate"
        help="Increase to recycle slow particles sooner."
        value={particles.dropRateBump}
        min={0}
        max={0.1}
        step={0.001}
        onChange={(value, source) =>
          updateNumber("dropRateBump", value, source)
        }
      />
      <NumberControl
        id="particle-count"
        label="Particle texture size"
        suffix="size"
        help="Particle count is this value squared. Higher values draw more particles."
        value={particles.particlesTextureSize}
        min={16}
        max={128}
        step={8}
        onChange={(value, source) =>
          updateNumber("particlesTextureSize", value, source)
        }
      />
    </>
  );
}

interface NumberControlProps {
  id: string;
  label: string;
  suffix: string;
  help: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (
    value: number,
    source: "slider" | "number",
  ) => boolean | void;
}

function NumberControl({
  id,
  label,
  suffix,
  help,
  value,
  min,
  max,
  step,
  onChange,
}: NumberControlProps) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const applyDraft = () => {
    const nextValue = Number(draft);
    if (
      Number.isFinite(nextValue) &&
      nextValue >= min &&
      nextValue <= max
    ) {
      const accepted = onChange(nextValue, "number");
      if (accepted === false) {
        recordWindDiagnosticEvent("ui.numeric-setting-rejected", {
          id,
          draft,
          min,
          max,
        });
        setDraft(String(value));
      }
    } else {
      recordWindDiagnosticEvent("ui.numeric-setting-rejected", {
        id,
        draft,
        min,
        max,
      });
      setDraft(String(value));
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={id}>{label}</Label>
        <div className="flex items-center gap-1">
          <Input
            id={id}
            type="number"
            className="h-8 w-24"
            value={draft}
            min={min}
            max={max}
            step={step}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={applyDraft}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                applyDraft();
              } else if (event.key === "Escape") {
                setDraft(String(value));
              }
            }}
          />
          <span className="w-12 text-xs text-muted-foreground">{suffix}</span>
        </div>
      </div>
      <input
        aria-label={`${label} slider`}
        type="range"
        className="w-full accent-primary"
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(event) =>
          onChange(event.target.valueAsNumber, "slider")
        }
      />
      <p className="text-xs text-muted-foreground">{help}</p>
    </div>
  );
}

function cameraPreset(
  id: string,
  accessibleName: string,
  label: string,
  altitude: number,
  pitchDegrees: number,
  framing?: {
    southOffsetM: number;
    heightAboveTerrainM: number | null;
  },
): CameraPreset {
  return {
    id,
    accessibleName,
    label,
    altitude,
    headingDegrees: 0,
    pitchDegrees,
    southOffsetM: framing?.southOffsetM ?? 0,
    heightAboveTerrainM: framing?.heightAboveTerrainM ?? null,
  };
}

async function placeCameraRelativeToTerrain(
  viewer: CesiumViewer,
  preset: CameraPreset,
  centerLongitude: number,
  centerLatitude: number,
): Promise<void> {
  const terrainHeight = await sampleMostDetailedHeight(
    viewer.terrainProvider,
    centerLongitude,
    centerLatitude,
  );
  if (viewer.isDestroyed()) return;
  if (terrainHeight === null) {
    toast.error("Terrain height is not available yet");
    return;
  }

  const cameraHeight =
    preset.heightAboveTerrainM === null
      ? preset.altitude
      : terrainHeight + preset.heightAboveTerrainM;
  const pitchDegrees = pitchTowardTarget(
    preset.southOffsetM,
    cameraHeight,
    terrainHeight,
  );
  const cameraLatitude =
    centerLatitude - preset.southOffsetM / METERS_PER_DEGREE_LATITUDE;
  placeCamera(
    viewer,
    centerLongitude,
    cameraLatitude,
    cameraHeight,
    pitchDegrees,
    preset.id,
  );
}

function pitchTowardTarget(
  horizontalDistanceM: number,
  cameraHeightM: number,
  targetHeightM: number,
): number {
  const drop = cameraHeightM - targetHeightM;
  return -CesiumMath.toDegrees(Math.atan2(drop, horizontalDistanceM));
}

function placeCamera(
  viewer: CesiumViewer,
  longitude: number,
  latitude: number,
  altitude: number,
  pitchDegrees: number,
  presetId: string,
): void {
  markWindSceneMutation("ui.camera-preset", {
    preset: presetId,
    altitude,
    pitchDegrees,
    longitude,
    latitude,
  });
  viewer.camera.setView({
    destination: Cartesian3.fromDegrees(longitude, latitude, altitude),
    orientation: {
      heading: 0,
      pitch: CesiumMath.toRadians(pitchDegrees),
      roll: 0,
    },
  });
  viewer.scene.requestRender();
}
