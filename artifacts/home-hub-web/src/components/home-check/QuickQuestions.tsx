import { useState } from "react";
import { ChevronLeft, Loader2 } from "lucide-react";
import { HomeCheckApiError, NOT_SURE, photoUrl, type HomeCheck } from "@/lib/homeCheck";

// Step two: a few questions the reviewer asked after a first look, about
// what a camera can't show. One at a time, answered with a tap.

export function QuickQuestions({ check, onAnswered }: { check: HomeCheck; onAnswered: (answers: Record<string, string>) => Promise<void> }) {
  const [at, setAt] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const question = check.questions[Math.min(at, check.questions.length - 1)];
  const photo = question?.photoId ? check.photos.find(item => item.id === question.photoId) : undefined;

  const send = async (all: Record<string, string>) => {
    setSending(true);
    setError("");
    try {
      await onAnswered(all);
    } catch (err) {
      setError(err instanceof HomeCheckApiError ? err.message : "Couldn't send your answers. Try again.");
      setSending(false);
    }
  };
  const answer = (value: string) => {
    const next = { ...answers, [question.id]: value };
    setAnswers(next);
    if (at + 1 < check.questions.length) setAt(at + 1); else void send(next);
  };

  if (sending) {
    return <div className="flex flex-col items-center gap-3 py-16 text-center"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /><p className="text-sm text-muted-foreground">Sending your answers…</p></div>;
  }
  const option = "flex min-h-12 w-full items-center justify-center rounded-2xl border-2 px-4 py-2 text-center text-base font-bold leading-snug";
  // Short answers pair up on a short phone, so they all show above the tab bar.
  const short = question.options.every(value => value.length <= 16);
  const pairs = short ? "[@media(max-height:700px)]:max-sm:grid-cols-2" : "";
  // With an odd number of answers, "Not sure" takes the empty place; otherwise it gets its own row.
  const lastRow = short && question.options.length % 2 === 0 ? "[@media(max-height:700px)]:max-sm:col-span-2" : "";
  return (
    <div className="mx-auto w-full max-w-md space-y-4">
      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <button type="button" onClick={() => setAt(Math.max(0, at - 1))} disabled={at === 0}
          className="inline-flex min-h-11 items-center gap-1 font-semibold hover:text-foreground disabled:invisible">
          <ChevronLeft className="h-4 w-4" /> Back
        </button>
        <span aria-live="polite">Question {at + 1} of {check.questions.length}</span>
      </div>
      {/* On a phone the photo sits small beside the question, so the answers stay on the screen. */}
      <div className={photo ? "flex items-start gap-3 sm:block sm:space-y-4" : "space-y-2 text-center sm:space-y-4"}>
        {photo && (
          <a href={photoUrl(check.id, photo.id)} target="_blank" rel="noreferrer" className="shrink-0 sm:block" aria-label="Open the photo this question is about">
            <img src={photoUrl(check.id, photo.id, "small")} alt="The photo this question is about"
              className="h-24 w-24 rounded-xl bg-muted object-cover sm:mx-auto sm:h-auto sm:max-h-[min(16rem,22vh)] sm:w-auto sm:max-w-full sm:rounded-2xl sm:object-contain" />
          </a>
        )}
        <div className="min-w-0 flex-1 space-y-1.5 sm:space-y-4 sm:text-center">
          <h2 className="break-words font-serif text-lg font-bold leading-snug text-foreground sm:text-2xl">{question.question}</h2>
          {question.why && <p className="break-words text-sm text-muted-foreground">{question.why}</p>}
        </div>
      </div>
      <div className={`grid grid-cols-1 gap-2 ${pairs}`}>
        {question.options.map(value => (
          <button key={value} type="button" onClick={() => answer(value)}
            className={`${option} ${answers[question.id] === value ? "border-primary bg-primary/10 text-primary" : "border-border bg-card text-foreground hover:border-primary/50"}`}>
            {value}
          </button>
        ))}
        <button type="button" onClick={() => answer(NOT_SURE)}
          className={`${option} ${lastRow} ${answers[question.id] === NOT_SURE ? "border-primary bg-primary/10 text-primary" : "border-dashed border-border bg-transparent text-muted-foreground hover:text-foreground"}`}>
          {NOT_SURE}
        </button>
      </div>
      {error && <p className="text-center text-sm font-medium text-destructive" role="alert">{error}</p>}
      <div className="text-center">
        <button type="button" onClick={() => void send(answers)} className="min-h-11 text-sm font-semibold text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
          Skip the rest
        </button>
      </div>
    </div>
  );
}
