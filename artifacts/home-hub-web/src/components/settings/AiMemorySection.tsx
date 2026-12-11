import { useState, useEffect, useCallback } from "react";
import { X, Brain, Sparkles } from "lucide-react";

// Settings → Account → AI memory.

// ── AiMemorySection ───────────────────────────────────────────────────────────
export interface Memory { id: number; content: string; category: string; source?: string | null; createdAt: string; }

export function memorySourceLabel(source?: string | null): string | null {
  if (source === "meals") return "from meal ratings";
  if (source === "chat") return "from chat";
  if (source === "auto") return "automatically learned";
  return null;
}

export function AiMemorySection() {
  const [memories, setMemories] = useState<Memory[]>([]);
  const [loading, setLoading] = useState(true);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/ai/memories");
      if (!res.ok) throw new Error("Could not load memories");
      const data = await res.json();
      setMemories(data.memories ?? []);
      setError(null);
    } catch {
      setError("Could not load memories. Please try again.");
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleDelete = async (id: number) => {
    setDeletingId(id);
    try {
      const res = await fetch(`/api/ai/memories/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Could not delete this memory");
      setMemories(prev => prev.filter(m => m.id !== id));
      setError(null);
    } catch {
      setError("Could not delete this memory. Please try again.");
    } finally {
      setDeletingId(null);
    }
  };

  if (loading) return (
    <div className="space-y-2">{[1,2,3].map(i => <div key={i} className="h-10 bg-muted animate-pulse rounded-xl" />)}</div>
  );

  if (memories.length === 0) return (
    <div className="flex flex-col items-center gap-3 py-8 text-center">
      {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
      <div className="w-12 h-12 rounded-full bg-primary/8 flex items-center justify-center">
        <Sparkles className="w-5 h-5 text-primary/50" />
      </div>
      <div>
        <p className="font-semibold text-sm text-foreground">Nothing remembered yet</p>
        <p className="text-xs text-muted-foreground mt-1 max-w-xs">
          The AI assistant learns your preferences as you chat. Try telling it about workout styles, food preferences, or household routines.
        </p>
      </div>
    </div>
  );

  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground mb-3">
        These facts are injected into every AI response — meal plans, workout suggestions, and the chat assistant all use them automatically.
      </p>
      {error && <p role="alert" className="text-sm font-medium text-destructive mb-2">{error}</p>}
      {memories.map(m => (
        <div key={m.id} className="group flex items-start gap-3 px-3.5 py-3 rounded-xl bg-primary/5 border border-primary/10 hover:border-primary/20 transition-colors">
          <Brain className="w-3.5 h-3.5 text-primary/60 mt-0.5 shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm text-foreground leading-snug">{m.content}</p>
            {memorySourceLabel(m.source) && (
              <p className="text-[10px] text-muted-foreground mt-1">{memorySourceLabel(m.source)}</p>
            )}
          </div>
          <button
            onClick={() => handleDelete(m.id)}
            disabled={deletingId === m.id}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground opacity-100 transition-colors hover:bg-destructive/10 hover:text-destructive disabled:opacity-40 sm:h-6 sm:w-6 sm:opacity-0 sm:group-hover:opacity-100"
            title="Forget this">
            <X className="w-3 h-3" />
          </button>
        </div>
      ))}
    </div>
  );
}
