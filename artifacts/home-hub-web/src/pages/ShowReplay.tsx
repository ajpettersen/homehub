import { Link, useParams } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { ShowReplayView } from "@/components/shows/ShowReplayView";
import { loadSavedShow } from "@/lib/savedShows";

/** /shows/:id — a saved show, on the whole window (SignedInApp.tsx draws it without the Shell). */
export default function ShowReplay() {
  const id = Number(useParams<{ id: string }>().id);
  const { data, error, isLoading } = useQuery({ queryKey: ["saved-show", id], queryFn: () => loadSavedShow(id), staleTime: Infinity, gcTime: 60_000, retry: 1, refetchOnWindowFocus: false });
  if (data) {
    return <ShowReplayView show={data.show} sound={data.sound} extra={
      <Link href="/kids?view=shows" aria-label="Close" className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-white/15 text-white active:opacity-80"><X className="h-6 w-6" aria-hidden /></Link>
    } />;
  }
  return (
    <div className="flex min-h-[100dvh] flex-col items-center justify-center gap-4 bg-background px-6 text-center">
      {isLoading ? <p role="status" className="font-semibold text-muted-foreground">Getting the show…</p> : (
        <>
          <p role="alert" className="font-bold text-foreground">{error?.message ?? "That show isn't here any more."}</p>
          <Link href="/kids?view=shows" className="flex min-h-11 items-center rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground">Back to Shows</Link>
        </>
      )}
    </div>
  );
}
