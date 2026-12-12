import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { applyTheme, cachedThemeId, themeById, type AppTheme } from "@/lib/themes";

const QUERY_KEY = ["household-theme"] as const;

async function readTheme(): Promise<string> {
  const response = await fetch("/api/household/theme", { cache: "no-store" });
  if (!response.ok) throw new Error(`theme ${response.status}`);
  return ((await response.json()) as { theme: string }).theme;
}

/**
 * The household's colour theme (Settings → Look & feel). Signed-in pages call
 * this (via the Shell) so the whole app wears it; until it loads, the theme
 * this browser showed last is used.
 */
export function useHouseholdTheme(): {
  theme: AppTheme;
  loaded: boolean;
  setTheme: (id: string) => Promise<void>;
  saving: boolean;
} {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: QUERY_KEY, queryFn: readTheme, staleTime: 5 * 60_000, retry: 1 });
  const id = query.data ?? cachedThemeId();

  useEffect(() => { applyTheme(id); }, [id]);

  const mutation = useMutation({
    mutationFn: async (next: string) => {
      const response = await fetch("/api/household/theme", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ theme: next }),
      });
      const body = await response.json().catch(() => null) as { theme?: string; error?: string } | null;
      if (!response.ok || !body?.theme) throw new Error(body?.error ?? "Couldn't save the theme. Please try again.");
      return body.theme;
    },
    onMutate: async next => {
      const previous = queryClient.getQueryData<string>(QUERY_KEY);
      queryClient.setQueryData(QUERY_KEY, next);
      return { previous };
    },
    onError: (_err, _next, context) => {
      if (context?.previous) queryClient.setQueryData(QUERY_KEY, context.previous);
    },
    onSuccess: saved => { queryClient.setQueryData(QUERY_KEY, saved); },
  });

  return {
    theme: themeById(id),
    loaded: query.isSuccess,
    setTheme: async next => { await mutation.mutateAsync(next); },
    saving: mutation.isPending,
  };
}
