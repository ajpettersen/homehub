import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Loader2 } from "lucide-react";
import { calls, limitUsd, overLimit, providerName, rowName, shownFeatures, towardLimit, usd, type AiUsageReport, type UsageTotals } from "@/lib/aiUsageView";

// Settings → Advanced → AI usage and cost: what the AI features have cost
// lately, by part of the app, and the lines the owner gets a phone alert at
// (api-server lib/aiUsage.ts). Read-only. The server answers 403 to everyone
// but an admin parent of the household that runs this HomeHub.

class Refused extends Error {}

async function readAiUsage(): Promise<AiUsageReport> {
  const response = await fetch("/api/ai-usage", { credentials: "include", cache: "no-store" });
  if (response.status === 403) throw new Refused();
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

function Tile({ label, totals, limit, testId }: { label: string; totals: UsageTotals; limit?: number; testId: string }) {
  const over = limit !== undefined && overLimit(totals.microUsd, limit);
  return (
    <div className="min-w-0 rounded-xl border border-border bg-background/60 px-4 py-3" data-testid={testId}>
      <p className="text-xs font-semibold text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-bold tabular-nums text-foreground">{usd(totals.microUsd)}</p>
      <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">{calls(totals.calls)}</p>
      {limit !== undefined && (
        <div className="mt-2.5">
          <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="presentation">
            <div className={`h-full rounded-full ${over ? "bg-destructive" : "bg-primary"}`} style={{ width: `${towardLimit(totals.microUsd, limit)}%` }} />
          </div>
          <p className={`mt-1 text-xs ${over ? "font-semibold text-destructive" : "text-muted-foreground"}`}>
            {over ? `Over your ${limitUsd(limit)} line` : `Alert at ${limitUsd(limit)}`}
          </p>
        </div>
      )}
    </div>
  );
}

export function AiUsageSection() {
  const query = useQuery({ queryKey: ["ai-usage"], queryFn: readAiUsage, retry: false, staleTime: 60_000 });

  if (query.isLoading) {
    return <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>;
  }
  if (query.error instanceof Refused) {
    return <p className="text-sm text-muted-foreground">Only an admin parent of the household that runs this HomeHub can see what its AI features cost.</p>;
  }
  if (query.isError || !query.data) {
    return (
      <p role="alert" className="text-sm font-semibold text-destructive">
        Couldn't load this. <button type="button" className="underline underline-offset-2" onClick={() => void query.refetch()}>Try again</button>
      </p>
    );
  }
  const report = query.data;
  if (!report.available) {
    return <p className="text-sm text-muted-foreground" data-testid="ai-usage-not-ready">Counting isn't switched on yet. It starts once this update is finished.</p>;
  }

  const features = shownFeatures(report.features);
  const unpriced = report.month.unpricedCalls;
  return (
    <div className="space-y-5" data-testid="ai-usage-section">
      <p className="text-sm text-muted-foreground">
        An estimate of what HomeHub's AI features have cost, at OpenAI's and Anthropic's list prices. Your bills from them are the real numbers.
      </p>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Tile label="Last 24 hours" totals={report.day} limit={report.limits.dayUsd} testId="ai-usage-day" />
        <Tile label="Last 7 days" totals={report.week} testId="ai-usage-week" />
        <Tile label="Last 30 days" totals={report.month} limit={report.limits.monthUsd} testId="ai-usage-month" />
      </div>

      <p className="text-sm text-muted-foreground">
        You get a phone alert when a day passes {limitUsd(report.limits.dayUsd)} or 30 days pass {limitUsd(report.limits.monthUsd)}, if "AI cost running high" is on
        in <Link href="/settings/account#notifications" className="font-semibold text-primary underline underline-offset-2">Notifications</Link> and
        this phone has notifications turned on.
      </p>

      <div>
        <h3 className="text-sm font-bold text-foreground">By part of the app, last 30 days</h3>
        {features.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">Nothing has been used yet.</p>
        ) : (
          <div className="mt-2 overflow-x-auto rounded-xl border border-border bg-background/60">
            <table className="w-full min-w-[26rem] text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th scope="col" className="px-3 py-2 font-semibold">Part</th>
                  <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-semibold">Calls</th>
                  <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-semibold">24 hours</th>
                  <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-semibold">30 days</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {features.map(row => (
                  <tr key={row.feature} data-testid={`ai-usage-row-${row.feature}`}>
                    <th scope="row" className="px-3 py-2 text-left font-medium text-foreground">{rowName(row.name)}</th>
                    <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{row.calls.toLocaleString("en-US")}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-muted-foreground">{usd(row.dayMicroUsd)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums text-foreground">{usd(row.microUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {report.models.length > 0 && (
        <details className="group">
          <summary className="cursor-pointer text-sm font-bold text-foreground marker:text-muted-foreground">By model</summary>
          <ul className="mt-2 divide-y divide-border rounded-xl border border-border bg-background/60 text-sm">
            {report.models.map(row => (
              <li key={`${row.provider}:${row.model}`} className="flex items-baseline justify-between gap-3 px-3 py-2">
                <span className="min-w-0 break-words text-foreground">
                  {row.model} <span className="text-xs text-muted-foreground">· {providerName(row.provider)} · {calls(row.calls)}</span>
                </span>
                <span className="shrink-0 font-semibold tabular-nums text-foreground">{row.unpricedCalls === row.calls ? "no price" : usd(row.microUsd)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {unpriced > 0 && (
        <p className="text-xs leading-relaxed text-muted-foreground" data-testid="ai-usage-unpriced">
          {calls(unpriced)} in the last 30 days couldn't be priced (a model with no price on file, or an answer that didn't say what it used) and
          {unpriced === 1 ? " is" : " are"} counted at $0, so the real total is a little higher.
        </p>
      )}
    </div>
  );
}
