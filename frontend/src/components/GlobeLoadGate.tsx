import { useEffect, useRef, useState } from "react";
import type { Viewer as CesiumViewer } from "cesium";
import { Button } from "@/components/ui/button";
import { GLOBE_LOAD_ATTEMPTS, ensureGlobeLoaded } from "@/lib/globe-load";

interface GlobeLoadGateProps {
  viewer: CesiumViewer | null;
}

export default function GlobeLoadGate({ viewer }: GlobeLoadGateProps) {
  const [phase, setPhase] = useState<"loading" | "ready" | "failed">("loading");
  const [attempt, setAttempt] = useState(1);
  const [restartToken, setRestartToken] = useState(0);
  const replaceFirst = useRef(false);

  useEffect(() => {
    if (!viewer) return;
    let cancelled = false;
    const replaceOnStart = replaceFirst.current;
    replaceFirst.current = false;
    setPhase("loading");
    void ensureGlobeLoaded(
      viewer,
      () => cancelled,
      setAttempt,
      replaceOnStart,
    ).then((loaded) => {
      if (!cancelled) setPhase(loaded ? "ready" : "failed");
    });
    return () => {
      cancelled = true;
    };
  }, [viewer, restartToken]);

  if (!viewer || phase === "ready") return null;

  return (
    <div
      role="status"
      className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-background px-6 text-center"
    >
      {phase === "loading" ? (
        <p className="text-sm text-muted-foreground">
          {attempt === 1
            ? "Loading terrain"
            : `Loading terrain, retry ${attempt} of ${GLOBE_LOAD_ATTEMPTS}`}
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            Terrain did not load.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              replaceFirst.current = true;
              setRestartToken((token) => token + 1);
            }}
          >
            Try again
          </Button>
        </>
      )}
    </div>
  );
}
