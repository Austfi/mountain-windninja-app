const MAX_EVENTS = 300;
const STABLE_DELAY_MS = 500;

export interface WindDiagnosticEvent {
  sequence: number;
  caseId: string | null;
  type: string;
  timestamp: string;
  elapsedMs: number;
  data: Record<string, unknown>;
}

export interface WindDiagnosticStatus {
  currentCaseId: string | null;
  activeRebuilds: number;
  latestGeneration: number | null;
  latestCollectionId: string | null;
  tileLoadCount: number;
  postRendersSinceMutation: number;
  sceneStable: boolean;
}

export interface WindDiagnosticSummary {
  currentCaseId: string | null;
  eventCount: number;
  durationMs: number | null;
  status: WindDiagnosticStatus;
  eventTypeCounts: Record<string, number>;
  phaseDurationsMs: Record<string, number[]>;
  annotations: unknown[];
  contextBefore: Record<string, unknown> | null;
  contextAfter: Record<string, unknown>;
  aggregates: {
    viewerRefAttaches: number;
    viewerRefDetaches: number;
    reactCommitCount: number;
    reactCommitTotalMs: number;
    reactCommitMaxMs: number;
    cameraMoveStarts: number;
    cameraMoveEnds: number;
    maximumTileLoadCount: number;
    lastTileLoadToZeroMs: number | null;
    rebuildStarts: number;
    rebuildDispositions: Record<string, number>;
    collectionAdds: number;
    collectionSwaps: number;
    collectionRemovals: number;
    staleGenerationExits: number;
    destroyedViewerExits: number;
    particleCreates: number;
    particleUpdates: number;
    particleVisibilityChanges: number;
    particleDestroys: number;
    interactionToStableMs: number | null;
  };
}

export interface WindDiagnosticSnapshot {
  generatedAt: string;
  summary: WindDiagnosticSummary;
  events: WindDiagnosticEvent[];
  annotations: Record<string, unknown[]>;
}

export interface WindVisualizationDiagnosticsApi {
  beginCase: (caseId: string) => void;
  summary: () => WindDiagnosticSummary;
  snapshot: () => WindDiagnosticSnapshot;
  annotate: (caseId: string, feedback: unknown) => void;
  clear: () => void;
  copy: () => Promise<void>;
}

export interface WindDiagnosticPhase {
  id: string;
  name: string;
  startedAt: number;
  startMark: string;
}

declare global {
  interface Window {
    __MWN_WIND_DIAGNOSTICS__?: WindVisualizationDiagnosticsApi;
    __MWN_WIND_DIAGNOSTIC_ERRORS_INSTALLED__?: boolean;
    __MWN_WIND_DIAGNOSTIC_RESIZE_INSTALLED__?: boolean;
  }
}

const isEnabled = import.meta.env.DEV;
const events: WindDiagnosticEvent[] = [];
const annotations = new Map<string, unknown[]>();
const activeRebuildIds = new Set<string>();
const objectIds = new WeakMap<object, string>();
const subscribers = new Set<() => void>();

let eventSequence = 0;
let identifierSequence = 0;
let currentCaseId: string | null = null;
let currentCaseStartedAt: number | null = null;
let currentContext: Record<string, unknown> = {};
let caseStartContext: Record<string, unknown> | null = null;
let lastStableAt: number | null = null;
let lastActivityAt = performance.now();
let stableTimer: number | null = null;
let status: WindDiagnosticStatus = {
  currentCaseId: null,
  activeRebuilds: 0,
  latestGeneration: null,
  latestCollectionId: null,
  tileLoadCount: 0,
  postRendersSinceMutation: 0,
  sceneStable: false,
};

export function recordWindDiagnosticEvent(
  type: string,
  data: Record<string, unknown> = {},
): void {
  if (!isEnabled) return;
  appendEvent(type, data);
}

export function updateWindDiagnosticContext(
  patch: Record<string, unknown>,
): void {
  if (!isEnabled) return;
  currentContext = { ...currentContext, ...patch };
}

export function markWindSceneMutation(
  type: string,
  data: Record<string, unknown> = {},
): void {
  if (!isEnabled) return;
  updateStatus({
    postRendersSinceMutation: 0,
    sceneStable: false,
  });
  appendEvent(type, data);
}

export function noteWindPostRender(
  data: Record<string, unknown> = {},
): void {
  if (!isEnabled || status.postRendersSinceMutation >= 2) return;

  const postRendersSinceMutation = status.postRendersSinceMutation + 1;
  updateStatus({ postRendersSinceMutation });
  appendEvent("scene.post-render", {
    ...data,
    postRendersSinceMutation,
  });
}

export function setWindTileLoadCount(
  tileLoadCount: number,
  data: Record<string, unknown> = {},
): void {
  if (!isEnabled || tileLoadCount === status.tileLoadCount) return;

  updateStatus({
    tileLoadCount,
    sceneStable: false,
  });
  appendEvent("terrain.tile-load", {
    ...data,
    tileLoadCount,
  });
}

export function beginWindDiagnosticRebuild(
  rebuildId: string,
  generation: number,
  data: Record<string, unknown> = {},
): void {
  if (!isEnabled) return;

  activeRebuildIds.add(rebuildId);
  updateStatus({
    activeRebuilds: activeRebuildIds.size,
    latestGeneration: generation,
    postRendersSinceMutation: 0,
    sceneStable: false,
  });
  appendEvent("arrows.rebuild-start", {
    ...data,
    rebuildId,
    generation,
  });
}

export function endWindDiagnosticRebuild(
  rebuildId: string,
  disposition: string,
  data: Record<string, unknown> = {},
): void {
  if (!isEnabled) return;

  activeRebuildIds.delete(rebuildId);
  updateStatus({
    activeRebuilds: activeRebuildIds.size,
  });
  appendEvent("arrows.rebuild-end", {
    ...data,
    rebuildId,
    disposition,
  });
}

export function setLatestWindCollection(
  collectionId: string | null,
): void {
  if (!isEnabled) return;
  updateStatus({ latestCollectionId: collectionId });
}

export function startWindDiagnosticPhase(
  name: string,
  data: Record<string, unknown> = {},
): WindDiagnosticPhase {
  const id = nextWindDiagnosticId("phase");
  const startMark = `mwn:${name}:${id}:start`;
  const startedAt = performance.now();

  if (isEnabled) {
    performance.mark(startMark);
    appendEvent("phase.start", { ...data, phase: name, phaseId: id });
  }

  return { id, name, startedAt, startMark };
}

export function finishWindDiagnosticPhase(
  phase: WindDiagnosticPhase,
  data: Record<string, unknown> = {},
): number {
  const finishedAt = performance.now();
  const durationMs = finishedAt - phase.startedAt;

  if (isEnabled) {
    const endMark = `mwn:${phase.name}:${phase.id}:end`;
    const measureName = `mwn:${phase.name}:${phase.id}`;
    performance.mark(endMark);
    performance.measure(measureName, phase.startMark, endMark);
    performance.clearMarks(phase.startMark);
    performance.clearMarks(endMark);
    appendEvent("phase.complete", {
      ...data,
      phase: phase.name,
      phaseId: phase.id,
      durationMs,
    });
  }

  return durationMs;
}

export function nextWindDiagnosticId(prefix: string): string {
  identifierSequence += 1;
  return `${prefix}-${identifierSequence}`;
}

export function getWindDiagnosticObjectId(
  value: object,
  prefix: string,
): string {
  const existing = objectIds.get(value);
  if (existing) return existing;

  const id = nextWindDiagnosticId(prefix);
  objectIds.set(value, id);
  return id;
}

export function getWindDiagnosticStatus(): WindDiagnosticStatus {
  return status;
}

export function subscribeWindDiagnostics(listener: () => void): () => void {
  subscribers.add(listener);
  return () => subscribers.delete(listener);
}

function beginCase(caseId: string): void {
  currentCaseId = caseId;
  currentCaseStartedAt = performance.now();
  caseStartContext = cloneRecord(currentContext);
  updateStatus({ currentCaseId: caseId });
  appendEvent("case.begin", {
    caseId,
    context: caseStartContext,
  });
}

function summarize(): WindDiagnosticSummary {
  const currentEvents = currentCaseId
    ? events.filter((event) => event.caseId === currentCaseId)
    : events;
  const eventTypeCounts: Record<string, number> = {};
  const phaseDurationsMs: Record<string, number[]> = {};
  const aggregates = createEmptyAggregates();
  let lastNonzeroTileLoadAt: number | null = null;

  for (const event of currentEvents) {
    eventTypeCounts[event.type] = (eventTypeCounts[event.type] ?? 0) + 1;
    if (
      event.type === "phase.complete" &&
      typeof event.data.phase === "string" &&
      typeof event.data.durationMs === "number"
    ) {
      (phaseDurationsMs[event.data.phase] ??= []).push(
        event.data.durationMs,
      );
    }

    switch (event.type) {
      case "viewer.ref-change":
        if (event.data.attached === true) {
          aggregates.viewerRefAttaches += 1;
        } else {
          aggregates.viewerRefDetaches += 1;
        }
        break;
      case "react.profiler-commit": {
        const duration =
          typeof event.data.actualDuration === "number"
            ? event.data.actualDuration
            : 0;
        aggregates.reactCommitCount += 1;
        aggregates.reactCommitTotalMs += duration;
        aggregates.reactCommitMaxMs = Math.max(
          aggregates.reactCommitMaxMs,
          duration,
        );
        break;
      }
      case "camera.move-start":
        aggregates.cameraMoveStarts += 1;
        break;
      case "camera.move-end":
        aggregates.cameraMoveEnds += 1;
        break;
      case "terrain.tile-load": {
        const count =
          typeof event.data.tileLoadCount === "number"
            ? event.data.tileLoadCount
            : 0;
        aggregates.maximumTileLoadCount = Math.max(
          aggregates.maximumTileLoadCount,
          count,
        );
        if (count > 0) {
          lastNonzeroTileLoadAt = event.elapsedMs;
        } else if (lastNonzeroTileLoadAt !== null) {
          aggregates.lastTileLoadToZeroMs =
            event.elapsedMs - lastNonzeroTileLoadAt;
        }
        break;
      }
      case "arrows.rebuild-start":
        aggregates.rebuildStarts += 1;
        break;
      case "arrows.rebuild-end": {
        const disposition = String(
          event.data.disposition ?? "unknown",
        );
        aggregates.rebuildDispositions[disposition] =
          (aggregates.rebuildDispositions[disposition] ?? 0) + 1;
        break;
      }
      case "arrows.collection-added":
        aggregates.collectionAdds += 1;
        break;
      case "arrows.collection-swap":
        aggregates.collectionSwaps += 1;
        if (event.data.previousCollectionId !== null) {
          aggregates.collectionRemovals += 1;
        }
        break;
      case "arrows.collection-cleanup":
        if (event.data.removed === true) {
          aggregates.collectionRemovals += 1;
        }
        break;
      case "arrows.rebuild-discarded":
        if (event.data.reason === "stale-generation") {
          aggregates.staleGenerationExits += 1;
        } else if (event.data.reason === "destroyed-viewer") {
          aggregates.destroyedViewerExits += 1;
        }
        break;
      case "particles.layer-create":
        aggregates.particleCreates += 1;
        break;
      case "particles.layer-update":
        aggregates.particleUpdates += 1;
        break;
      case "particles.visibility-change":
        aggregates.particleVisibilityChanges += 1;
        break;
      case "particles.layer-destroy":
        aggregates.particleDestroys += 1;
        break;
    }
  }

  aggregates.interactionToStableMs =
    currentCaseStartedAt !== null &&
    lastStableAt !== null &&
    lastStableAt >= currentCaseStartedAt
      ? lastStableAt - currentCaseStartedAt
      : null;

  return {
    currentCaseId,
    eventCount: currentEvents.length,
    durationMs:
      currentCaseStartedAt === null
        ? null
        : performance.now() - currentCaseStartedAt,
    status: { ...status },
    eventTypeCounts,
    phaseDurationsMs,
    annotations: currentCaseId
      ? [...(annotations.get(currentCaseId) ?? [])]
      : [],
    contextBefore: caseStartContext
      ? cloneRecord(caseStartContext)
      : null,
    contextAfter: cloneRecord(currentContext),
    aggregates,
  };
}

function snapshot(): WindDiagnosticSnapshot {
  return {
    generatedAt: new Date().toISOString(),
    summary: summarize(),
    events: events.map((event) => ({
      ...event,
      data: { ...event.data },
    })),
    annotations: Object.fromEntries(
      [...annotations.entries()].map(([caseId, feedback]) => [
        caseId,
        [...feedback],
      ]),
    ),
  };
}

function annotate(caseId: string, feedback: unknown): void {
  const caseAnnotations = annotations.get(caseId) ?? [];
  caseAnnotations.push(feedback);
  annotations.set(caseId, caseAnnotations);
  appendEvent("case.feedback", { caseId, feedback });
}

function clearDiagnostics(): void {
  events.length = 0;
  annotations.clear();
  currentCaseId = null;
  currentCaseStartedAt = null;
  caseStartContext = null;
  updateStatus({ currentCaseId: null });
}

async function copyDiagnostics(): Promise<void> {
  await navigator.clipboard.writeText(
    `${JSON.stringify(snapshot(), null, 2)}\n`,
  );
}

function appendEvent(
  type: string,
  data: Record<string, unknown>,
): void {
  const now = performance.now();
  eventSequence += 1;
  lastActivityAt = now;

  events.push({
    sequence: eventSequence,
    caseId: currentCaseId,
    type,
    timestamp: new Date().toISOString(),
    elapsedMs: now,
    data,
  });
  if (events.length > MAX_EVENTS) {
    events.splice(0, events.length - MAX_EVENTS);
  }

  if (status.sceneStable) {
    updateStatus({ sceneStable: false });
  }
  scheduleStableCheck();
}

function scheduleStableCheck(): void {
  if (stableTimer !== null) {
    window.clearTimeout(stableTimer);
  }

  stableTimer = window.setTimeout(() => {
    stableTimer = null;
    const hasBeenQuiet =
      performance.now() - lastActivityAt >= STABLE_DELAY_MS;
    const sceneStable =
      hasBeenQuiet &&
      status.activeRebuilds === 0 &&
      status.tileLoadCount === 0 &&
      status.postRendersSinceMutation >= 2;
    if (sceneStable !== status.sceneStable) {
      if (sceneStable) {
        lastStableAt = performance.now();
      }
      updateStatus({ sceneStable });
    }
  }, STABLE_DELAY_MS + 10);
}

function updateStatus(patch: Partial<WindDiagnosticStatus>): void {
  status = { ...status, ...patch };
  notifySubscribers();
}

function notifySubscribers(): void {
  subscribers.forEach((listener) => listener());
}

function cloneRecord(
  value: Record<string, unknown>,
): Record<string, unknown> {
  return structuredClone(value);
}

function createEmptyAggregates(): WindDiagnosticSummary["aggregates"] {
  return {
    viewerRefAttaches: 0,
    viewerRefDetaches: 0,
    reactCommitCount: 0,
    reactCommitTotalMs: 0,
    reactCommitMaxMs: 0,
    cameraMoveStarts: 0,
    cameraMoveEnds: 0,
    maximumTileLoadCount: 0,
    lastTileLoadToZeroMs: null,
    rebuildStarts: 0,
    rebuildDispositions: {},
    collectionAdds: 0,
    collectionSwaps: 0,
    collectionRemovals: 0,
    staleGenerationExits: 0,
    destroyedViewerExits: 0,
    particleCreates: 0,
    particleUpdates: 0,
    particleVisibilityChanges: 0,
    particleDestroys: 0,
    interactionToStableMs: null,
  };
}

const diagnosticsApi: WindVisualizationDiagnosticsApi = {
  beginCase,
  summary: summarize,
  snapshot,
  annotate,
  clear: clearDiagnostics,
  copy: copyDiagnostics,
};

if (isEnabled) {
  window.__MWN_WIND_DIAGNOSTICS__ = diagnosticsApi;
  updateWindDiagnosticContext({
    viewport: readViewport(),
  });

  if (!window.__MWN_WIND_DIAGNOSTIC_ERRORS_INSTALLED__) {
    window.__MWN_WIND_DIAGNOSTIC_ERRORS_INSTALLED__ = true;
    window.addEventListener("error", (event) => {
      recordWindDiagnosticEvent("browser.error", {
        message: event.message,
        filename: event.filename,
        line: event.lineno,
        column: event.colno,
      });
    });
    window.addEventListener("unhandledrejection", (event) => {
      recordWindDiagnosticEvent("browser.unhandled-rejection", {
        reason: String(event.reason),
      });
    });
  }

  if (!window.__MWN_WIND_DIAGNOSTIC_RESIZE_INSTALLED__) {
    window.__MWN_WIND_DIAGNOSTIC_RESIZE_INSTALLED__ = true;
    window.addEventListener("resize", () => {
      const viewport = readViewport();
      updateWindDiagnosticContext({ viewport });
      markWindSceneMutation("browser.resize", viewport);
    });
  }
}

function readViewport(): Record<string, number> {
  return {
    width: window.innerWidth,
    height: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio,
  };
}
