import { Component, Suspense, lazy, useEffect, useState, type ComponentProps, type ComponentType, type ReactNode } from "react";
import type KioskGameStageView from "./KioskGameStageView";
import { useGameStage } from "@/lib/kioskGameStage";
import { stopGameHype, useGameHype } from "./kioskGameHypePlayer";

// The cartoon stage's place on the wall screen (lib/kioskGameStage.ts). The
// drawings are their own download, fetched when a game's pop-up arrives, so
// Home barely grows. If they can't be fetched or drawn the show plays on
// without them, with Stop on the pop-up as before.

/** It fades this long, still taking taps, so a second tap on Stop never lands on what's behind it. */
export const STAGE_LEAVE_MS = 350;

const Nothing = (_: ComponentProps<typeof KioskGameStageView>): ReactNode => null;
const load = (): Promise<{ default: ComponentType<ComponentProps<typeof KioskGameStageView>> }> => import("./KioskGameStageView");
const StageView = lazy(() => load().catch(() => ({ default: Nothing })));

class StageBoundary extends Component<{ children: ReactNode }, { broken: boolean }> {
  state = { broken: false };
  static getDerivedStateFromError() { return { broken: true }; }
  render() { return this.state.broken ? null : this.props.children; }
}

export function KioskGameStage({ familyName }: { familyName: string | null | undefined }) {
  const stage = useGameStage();
  const { game } = useGameHype();
  /** Up, or on its way out (its last picture fades). */
  const [shown, setShown] = useState(false);
  if (stage.up && !shown) setShown(true);
  const waiting = game !== null;
  useEffect(() => { if (waiting) void load().catch(() => undefined); }, [waiting]);
  useEffect(() => {
    if (stage.up || !shown) return;
    const timer = window.setTimeout(() => setShown(false), STAGE_LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [stage.up, shown]);
  if (!shown) return null;
  return (
    <StageBoundary>
      <Suspense fallback={null}>
        <StageView stage={stage} familyName={familyName} onStop={stopGameHype} leaveMs={STAGE_LEAVE_MS} />
      </Suspense>
    </StageBoundary>
  );
}
