import {
  BoundingSphere,
  HeightReference,
  TaskProcessor,
  type Entity,
  type JulianDate,
  type Viewer as CesiumViewer,
} from "cesium";
import { recordWindDiagnosticEvent } from "@/lib/wind-visualization-diagnostics";

export const GROUND_GEOMETRY_ATTEMPTS = 3;

const ATTEMPT_TIMEOUT_MS = 10_000;
const CHECK_INTERVAL_MS = 200;
const PRIMITIVE_FAILED = 6;
const GROUND_BUILD_DONE = 0;
const GEOMETRY_WORKER_NAMES = new Set(["createGeometry", "combineGeometry"]);
const boundingSphereScratch = new BoundingSphere();

type GeometryProcessor = TaskProcessor & {
  _workerPath: string;
  _worker?: Worker;
};

type GroundShape = {
  ready?: boolean;
  geometryInstances?: { id?: unknown } | { id?: unknown }[];
  _error?: unknown;
  _state?: number;
  _primitive?: GroundShape;
  length?: number;
  get?: (index: number) => unknown;
  _collectionsArray?: unknown[];
  _primitives?: unknown[];
};

type RetryReason = "timeout" | "worker-error" | "render-error";

type PatchedSchedule = TaskProcessor["scheduleTask"] & {
  __mwnGroundGeometrySchedule?: boolean;
};

const processors = new Set<GeometryProcessor>();
const watchedWorkers = new WeakSet<Worker>();
const retiredWorkers = new WeakSet<Worker>();
const workerFailedListeners = new Set<() => void>();
const primitiveEntityIds = new WeakMap<object, Set<string>>();

export function watchGroundGeometry(viewer: CesiumViewer): () => void {
  installGeometryWorkerTracking();

  const attempts = new Map<string, number>();
  const startedAt = new Map<string, number>();
  const quietUntil = new Map<string, number>();
  const retryRequestedAt = new Map<string, number>();
  const givenUp = new Set<string>();
  let queuedReason: RetryReason | null = null;
  let removedRenderError = () => {};

  const onWorkerFailed = () => {
    queueRetry("worker-error");
  };
  workerFailedListeners.add(onWorkerFailed);

  const removeRenderError = viewer.scene.renderError.addEventListener(
    (_scene, error) => {
      if (!isGroundGeometryError(error) && !hasFailedGroundShape(viewer)) return;
      queueRetry("render-error");
    },
  );
  removedRenderError = removeRenderError;

  const interval = window.setInterval(() => {
    if (viewer.isDestroyed()) return;
    const failed = drapedEntities(viewer).some(
      (entity) => !givenUp.has(entity.id) && isGroundFailed(viewer, entity),
    );
    retryDue(failed ? "render-error" : "timeout");
  }, CHECK_INTERVAL_MS);

  function queueRetry(reason: RetryReason) {
    if (viewer.isDestroyed()) return;
    if (reason !== "timeout") noteExternalFailure(performance.now());
    if (queuedReason === "render-error") return;
    if (queuedReason === "worker-error" && reason === "timeout") return;
    const alreadyQueued = queuedReason !== null;
    queuedReason = reason;
    if (alreadyQueued) return;
    window.setTimeout(() => {
      const chosen = queuedReason ?? "timeout";
      queuedReason = null;
      if (!viewer.isDestroyed()) retryDue(chosen);
    }, 0);
  }

  function noteExternalFailure(now: number) {
    for (const entity of drapedEntities(viewer)) {
      if (givenUp.has(entity.id) || isGroundReady(viewer, entity)) continue;
      retryRequestedAt.set(entity.id, now);
    }
  }

  function retryDue(reason: RetryReason) {
    const now = performance.now();
    const due: Entity[] = [];
    const liveIds = new Set<string>();
    let gaveUp = false;

    for (const entity of drapedEntities(viewer)) {
      liveIds.add(entity.id);
      if (!entityNeedsRetry(entity, now, reason !== "timeout")) continue;
      const used = attempts.get(entity.id) ?? 1;
      if (used >= GROUND_GEOMETRY_ATTEMPTS) {
        givenUp.add(entity.id);
        gaveUp = true;
        recordWindDiagnosticEvent("ground-geometry.gave-up", {
          entityId: entity.id,
          attempts: used,
          reason,
        });
        continue;
      }
      due.push(entity);
    }

    forgetMissing(liveIds, attempts);
    forgetMissing(liveIds, startedAt);
    forgetMissing(liveIds, quietUntil);
    forgetMissing(liveIds, retryRequestedAt);
    for (const entityId of givenUp) {
      if (!liveIds.has(entityId)) givenUp.delete(entityId);
    }

    if (due.length === 0) {
      if (gaveUp || reason === "render-error") {
        clearGroundErrors(viewer);
        resumeRendering(viewer);
      }
      return;
    }

    // Cesium keeps a dead geometry worker and posts the next shape to it.
    // Drop it before the new attempt, the same way a failed terrain startup
    // has to be cleared before the next load.
    retireGeometryWorkers();
    clearGroundErrors(viewer);

    for (const entity of due) {
      const nextAttempt = (attempts.get(entity.id) ?? 1) + 1;
      const restartedAt = performance.now();
      attempts.set(entity.id, nextAttempt);
      startedAt.set(entity.id, restartedAt);
      quietUntil.set(entity.id, restartedAt + CHECK_INTERVAL_MS * 3);
      retryRequestedAt.delete(entity.id);
      rebuildEntity(viewer, entity);
      recordWindDiagnosticEvent("ground-geometry.retry", {
        entityId: entity.id,
        attempt: nextAttempt,
        reason,
      });
    }

    resumeRendering(viewer);
  }

  function entityNeedsRetry(
    entity: Entity,
    now: number,
    immediate: boolean,
  ): boolean {
    if (givenUp.has(entity.id)) return false;
    if (isGroundReady(viewer, entity)) {
      attempts.delete(entity.id);
      startedAt.delete(entity.id);
      quietUntil.delete(entity.id);
      retryRequestedAt.delete(entity.id);
      givenUp.delete(entity.id);
      return false;
    }

    const quiet = quietUntil.get(entity.id) ?? 0;
    if (now < quiet) return false;

    const failed = isGroundFailed(viewer, entity);
    const failureRequested = retryRequestedAt.has(entity.id);
    if (!startedAt.has(entity.id)) {
      startedAt.set(entity.id, now);
      attempts.set(entity.id, 1);
      return immediate || failed || failureRequested;
    }
    if (immediate || failed || failureRequested) return true;
    const started = startedAt.get(entity.id) ?? now;
    return now - started >= ATTEMPT_TIMEOUT_MS;
  }

  return () => {
    window.clearInterval(interval);
    removedRenderError();
    workerFailedListeners.delete(onWorkerFailed);
  };
}

function installGeometryWorkerTracking(): void {
  const prototype = TaskProcessor.prototype as TaskProcessor & {
    scheduleTask: PatchedSchedule;
  };
  if (prototype.scheduleTask.__mwnGroundGeometrySchedule) return;

  const original = prototype.scheduleTask;
  const patched: PatchedSchedule = function (
    this: TaskProcessor,
    parameters,
    transferableObjects,
  ) {
    const scheduled = original.call(this, parameters, transferableObjects);
    const processor = this as GeometryProcessor;
    if (GEOMETRY_WORKER_NAMES.has(processor._workerPath)) {
      processors.add(processor);
      watchWorker(processor);
    }
    return scheduled;
  };
  patched.__mwnGroundGeometrySchedule = true;
  prototype.scheduleTask = patched;
}

function watchWorker(processor: GeometryProcessor): void {
  const worker = processor._worker;
  if (!worker || watchedWorkers.has(worker)) return;
  watchedWorkers.add(worker);
  worker.addEventListener("error", () => {
    if (retiredWorkers.has(worker)) return;
    retireProcessor(processor);
    for (const listener of workerFailedListeners) listener();
  });
}

function retireGeometryWorkers(): void {
  for (const processor of processors) retireProcessor(processor);
}

function retireProcessor(processor: GeometryProcessor): void {
  const worker = processor._worker;
  if (!worker) return;
  retiredWorkers.add(worker);
  processor._worker = undefined;
  worker.terminate();
}

function drapedEntities(viewer: CesiumViewer): Entity[] {
  const time = viewer.clock.currentTime;
  return viewer.entities.values.filter((entity) => isDraped(entity, time));
}

function isDraped(entity: Entity, time: JulianDate): boolean {
  const rectangle = entity.rectangle;
  if (rectangle) {
    const reference = rectangle.heightReference?.getValue(time);
    if (reference === HeightReference.CLAMP_TO_GROUND) return true;
  }
  return entity.polyline?.clampToGround?.getValue(time) === true;
}

function isGroundReady(viewer: CesiumViewer, entity: Entity): boolean {
  // The ground shape throws away its geometry once it is built, so a later
  // look at that geometry misses a picture that is already on the terrain.
  // Cesium's own bounding-sphere check stays DONE after that.
  const display = viewer.dataSourceDisplay as CesiumViewer["dataSourceDisplay"] & {
    getBoundingSphere?: (
      target: Entity,
      allowPartial: boolean,
      result: BoundingSphere,
    ) => number;
  };
  if (!display.getBoundingSphere) return false;
  try {
    return (
      display.getBoundingSphere(entity, false, boundingSphereScratch) ===
      GROUND_BUILD_DONE
    );
  } catch {
    return false;
  }
}

function isGroundFailed(viewer: CesiumViewer, entity: Entity): boolean {
  let failed = false;
  eachGroundShape(viewer, (shape) => {
    rememberShapeEntity(shape);
    if (!shapeClaims(shape, entity.id)) return;
    if (shapeFailed(shape)) failed = true;
  });
  return failed;
}

function hasFailedGroundShape(viewer: CesiumViewer): boolean {
  let failed = false;
  eachGroundShape(viewer, (shape) => {
    if (shapeFailed(shape)) failed = true;
  });
  return failed;
}

function clearGroundErrors(viewer: CesiumViewer): void {
  eachGroundShape(viewer, (shape) => {
    if (shapeFailed(shape)) clearShapeError(shape);
  });
}

function eachGroundShape(
  viewer: CesiumViewer,
  visit: (shape: GroundShape) => void,
): void {
  const pending: unknown[] = [viewer.scene.groundPrimitives];
  const seen = new Set<object>();

  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    const shape = current as GroundShape;

    if (typeof shape.get === "function" && typeof shape.length === "number") {
      for (let index = 0; index < shape.length; index += 1) {
        pending.push(shape.get(index));
      }
      continue;
    }
    if (Array.isArray(shape._collectionsArray)) {
      pending.push(...shape._collectionsArray);
      continue;
    }
    if (Array.isArray(shape._primitives)) {
      pending.push(...shape._primitives);
      continue;
    }
    visit(shape);
  }
}

function rememberShapeEntity(shape: GroundShape): void {
  const entityIds = entityIdsFromInstances(shape);
  if (entityIds.size === 0) return;
  const known = primitiveEntityIds.get(shape) ?? new Set<string>();
  for (const entityId of entityIds) known.add(entityId);
  primitiveEntityIds.set(shape, known);
}

function shapeClaims(shape: GroundShape, entityId: string): boolean {
  return primitiveEntityIds.get(shape)?.has(entityId) ?? false;
}

function entityIdsFromInstances(shape: GroundShape): Set<string> {
  const entityIds = new Set<string>();
  const instances = shape.geometryInstances;
  if (!instances) return entityIds;
  const list = Array.isArray(instances) ? instances : [instances];
  for (const instance of list) {
    const id = instance.id;
    if (id && typeof id === "object" && "id" in id && typeof id.id === "string") {
      entityIds.add(id.id);
    }
  }
  return entityIds;
}

function shapeFailed(shape: GroundShape): boolean {
  if (shape._error) return true;
  if (shapeState(shape) === PRIMITIVE_FAILED) return true;
  return false;
}

function shapeState(shape: GroundShape): number | undefined {
  if (typeof shape._state === "number") return shape._state;
  if (shape._primitive) return shapeState(shape._primitive);
  return undefined;
}

function clearShapeError(shape: GroundShape): void {
  shape._error = undefined;
  if (shape._primitive) clearShapeError(shape._primitive);
}

function rebuildEntity(viewer: CesiumViewer, entity: Entity): void {
  if (!viewer.entities.contains(entity)) return;
  viewer.entities.remove(entity);
  viewer.entities.add(entity);
}

function resumeRendering(viewer: CesiumViewer): void {
  const container = viewer.cesiumWidget.container;
  const button = container.querySelector(
    ".cesium-widget-errorPanel .cesium-button",
  );
  if (button instanceof HTMLButtonElement) button.click();

  // The frame that failed has already asked for one more draw. Wait for that
  // draw to exit, then start the loop again. Starting it sooner runs two loops.
  window.requestAnimationFrame(() => {
    if (viewer.isDestroyed() || viewer.useDefaultRenderLoop) return;
    viewer.useDefaultRenderLoop = true;
  });
}

function isGroundGeometryError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("createRectangleGeometry") ||
    message.includes("createPolylineGeometry") ||
    message.includes("combineGeometry") ||
    message.includes("createGeometry") ||
    message.includes("dynamically imported module")
  );
}

function forgetMissing(liveIds: Set<string>, values: Map<string, number>): void {
  for (const entityId of values.keys()) {
    if (!liveIds.has(entityId)) values.delete(entityId);
  }
}
