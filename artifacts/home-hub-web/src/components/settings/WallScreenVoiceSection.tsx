import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Switch } from "@/components/ui/switch";

/** Settings → Voice (Wall screen group): whether Talk answers general questions with AI. */
export function WallScreenVoiceSection() {
  const [generalQuestions, setGeneralQuestions] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/household/kiosk-voice", { cache: "no-store" });
        if (!response.ok) throw new Error();
        const body = await response.json() as { generalQuestions: boolean };
        if (!cancelled) setGeneralQuestions(body.generalQuestions);
      } catch {
        if (!cancelled) setError("Couldn't load the voice settings.");
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const change = async (value: boolean) => {
    const before = generalQuestions;
    setGeneralQuestions(value);
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/household/kiosk-voice", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ generalQuestions: value }),
      });
      if (!response.ok) throw new Error();
    } catch {
      setGeneralQuestions(before);
      setError("Couldn't save that. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Tap Talk on the wall screen to set timers, play music, check off chores, add a reminder or ask about the week.
        Simple commands are handled on their own. Anything else goes to AI, which sees the week's calendar, meals, chores,
        reminders, weather and music, so it can answer things like "do we need to leave soon?". It can only do those same
        wall screen actions. What people say is only remembered for two minutes, for follow-up questions.
      </p>
      {generalQuestions === null && !error
        ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
        : generalQuestions !== null && (
          <label className="flex items-start gap-4 rounded-xl border border-border p-4">
            <span className="flex-1 space-y-1">
              <span className="block text-sm font-semibold">Answer general questions</span>
              <span className="block text-xs text-muted-foreground">
                Short, kid-friendly answers to things like "how do you spell necessary" or "how many ounces in a cup". No web browsing; anything unsuitable is politely refused.
              </span>
            </span>
            <Switch
              checked={generalQuestions}
              disabled={busy}
              aria-label="Answer general questions"
              onCheckedChange={value => void change(value)}
            />
          </label>
        )}
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}
