import { useRef, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, Copy, Link2, MonitorPlay, Play, Trash2 } from "lucide-react";
import { CardBones } from "@/components/brand/PageSkeleton";
import { ConfirmActionDialog } from "@/components/ui/confirm-action-dialog";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatDateOnly } from "@/lib/dateOnly";
import { SAVED_SHOWS_KEY, deleteSavedShow, listSavedShows, shareShow, stopSharing, type SavedShow } from "@/lib/savedShows";
import { clockLength, showTitle } from "@/lib/showReplay";

/**
 * Kids → Shows (parents): the family news and pregame shows the kitchen
 * screen played, to watch again, share or delete. They go by themselves after
 * two weeks (api-server lib/savedShows.ts).
 */
export function SavedShows() {
  const client = useQueryClient();
  const { data, isLoading, isError, refetch } = useQuery({ queryKey: SAVED_SHOWS_KEY, queryFn: listSavedShows });
  const [deleting, setDeleting] = useState<SavedShow | null>(null);
  const [sharing, setSharing] = useState<SavedShow | null>(null);
  const changed = () => client.invalidateQueries({ queryKey: SAVED_SHOWS_KEY });
  const remove = useMutation({ mutationFn: deleteSavedShow, onSuccess: () => { setDeleting(null); void changed(); } });

  if (isLoading) return <CardBones lines={3} className="rounded-3xl" />;
  if (isError || !data) {
    return (
      <div className="flex items-center gap-3 rounded-3xl border-2 border-destructive/20 bg-destructive/5 p-4">
        <p className="flex-1 text-sm font-medium text-destructive">Couldn't load the shows.</p>
        <button type="button" onClick={() => void refetch()} className="min-h-11 rounded-lg border border-destructive/30 px-3 text-sm font-bold hover:bg-destructive/10">Try again</button>
      </div>
    );
  }
  return (
    <section className="space-y-4" aria-label="Saved shows">
      {data.ready
        ? <p className="text-sm text-muted-foreground">The family news and pregame shows from the kitchen screen, kept for {data.keepDays} days.</p>
        : <p className="flex items-center gap-3 rounded-3xl border-2 border-border bg-card p-5 text-foreground"><MonitorPlay className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden /> Saved shows aren't switched on yet. Once they are, each news or pregame show the kitchen screen plays will be here to watch again.</p>}
      {data.ready && data.shows.length === 0 && (
        <p className="flex items-center gap-3 rounded-3xl border-2 border-border bg-card p-5 text-foreground"><MonitorPlay className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden /> No shows yet. The next one that plays all the way through on the kitchen screen will show up here.</p>
      )}
      {data.shows.length > 0 && (
        <ul className="divide-y divide-border overflow-hidden rounded-3xl border-2 border-border bg-card">
          {data.shows.map(show => (
            <li key={show.id} className="flex flex-col gap-3 p-4 sm:p-5 lg:flex-row lg:items-center">
              <div className="min-w-0 flex-1">
                <p className="break-words font-bold text-foreground">{showTitle(show)}</p>
                <p className="text-sm text-muted-foreground">{formatDateOnly(show.day, "EEEE, MMM d")} · {clockLength(show.durationMs)}</p>
                {show.sharedUntil && <p className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-primary"><Link2 className="h-4 w-4 shrink-0" aria-hidden /> Shared until {linkEnds(show.sharedUntil)}</p>}
              </div>
              <div className="flex shrink-0 gap-2">
                <Link href={`/shows/${show.id}`} className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90 lg:flex-none"><Play className="h-4 w-4 fill-current" aria-hidden /> Watch</Link>
                <button type="button" onClick={() => setSharing(show)} className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl border-2 border-border px-4 text-sm font-bold text-foreground hover:bg-muted lg:flex-none"><Link2 className="h-4 w-4" aria-hidden /> Share</button>
                <button type="button" onClick={() => { remove.reset(); setDeleting(show); }} aria-label={`Delete ${showTitle(show)}, ${formatDateOnly(show.day, "MMM d")}`} className="flex min-h-11 min-w-11 items-center justify-center rounded-xl border-2 border-border text-muted-foreground hover:bg-muted hover:text-foreground"><Trash2 className="h-4 w-4" aria-hidden /></button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <ConfirmActionDialog open={deleting !== null} onOpenChange={open => { if (!open) setDeleting(null); }} title="Delete this show?"
        description={deleting?.sharedUntil ? "Its link stops working too. It can't be brought back." : "It can't be brought back."}
        confirmLabel="Delete" destructive pending={remove.isPending} error={remove.isError ? remove.error.message : null} onConfirm={() => { if (deleting) remove.mutate(deleting.id); }} />
      {sharing && <ShareDialog key={sharing.id} show={sharing} days={data.shareDays} onChanged={() => void changed()} onClose={() => setSharing(null)} />}
    </section>
  );
}

const linkEnds = (until: string) => new Date(until).toLocaleString(undefined, { weekday: "long", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Off until a parent has read what a link gives away and taps the button. */
function ShareDialog({ show, days, onChanged, onClose }: { show: SavedShow; days: number; onChanged: () => void; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const [refused, setRefused] = useState(false);
  const address = useRef<HTMLInputElement>(null);
  const [until, setUntil] = useState(show.sharedUntil);
  const make = useMutation({ mutationFn: () => shareShow(show.id), onSuccess: made => { setUntil(made.until); setCopied(false); setRefused(false); onChanged(); } });
  const stop = useMutation({ mutationFn: () => stopSharing(show.id), onSuccess: () => { make.reset(); setUntil(null); onChanged(); } });
  const link = make.data?.link ?? null;
  const problem = make.error ?? stop.error;
  const busy = make.isPending || stop.isPending;
  const copy = async () => {
    if (!link) return;
    try { await navigator.clipboard.writeText(link); setCopied(true); setRefused(false); } catch { setRefused(true); address.current?.select(); }
  };
  const button = "flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-bold disabled:opacity-60";
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent aria-describedby="share-show-about" className="w-[calc(100%-1.5rem)] max-w-md rounded-2xl">
        <DialogHeader>
          <DialogTitle className="px-8 sm:px-0">Share {showTitle(show).replace(/^Family/, "the family")}</DialogTitle>
          <p id="share-show-about" className="px-6 text-sm text-muted-foreground sm:pl-0">{until ? `A link is on until ${linkEnds(until)}. Anyone who has it can watch this show.` : "Nobody outside HomeHub can see this show."}</p>
        </DialogHeader>
        <div className="flex gap-3 rounded-xl border-2 border-destructive/30 bg-destructive/5 p-3 text-sm text-foreground">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden />
          <p>
            <strong>Anyone with the link can watch without signing in, and see and hear the kids' names and the family's plans.</strong>{" "}
            They can pass it on. It works for {days} days at most, for this show only, and you can turn it off here.
          </p>
        </div>
        {until && !link && <p className="text-sm text-muted-foreground">HomeHub doesn't keep the address. Making a new link stops the old one.</p>}
        {link && (
          <div className="space-y-2">
            <input ref={address} readOnly value={link} aria-label="Link to the show" onFocus={event => event.target.select()} className="min-h-11 w-full rounded-xl border-2 border-border bg-background px-3 text-sm text-foreground" />
            {refused
              ? <p role="alert" className="text-sm font-medium text-destructive">Couldn't copy. Press and hold the address above.</p>
              : <p className="text-sm text-muted-foreground">Copy it now: HomeHub doesn't keep the address.</p>}
          </div>
        )}
        {problem && <p role="alert" className="text-sm font-medium text-destructive">{problem.message}</p>}
        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          {link
            ? <button type="button" onClick={() => void copy()} className={`${button} bg-primary text-primary-foreground hover:bg-primary/90`}>{copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />} {copied ? "Copied" : "Copy link"}</button>
            : <button type="button" disabled={busy} onClick={() => make.mutate()} className={`${button} bg-primary text-primary-foreground hover:bg-primary/90`}><Link2 className="h-4 w-4" aria-hidden /> {until ? "Make a new link" : "Make a link"}</button>}
          {until && <button type="button" disabled={busy} onClick={() => stop.mutate()} className={`${button} border-2 border-border text-foreground hover:bg-muted`}>Turn the link off</button>}
          <button type="button" onClick={onClose} className={`${button} text-muted-foreground hover:bg-muted`}>{until ? "Done" : "Cancel"}</button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
