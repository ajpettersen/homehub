// Settings → Advanced → AI usage and cost: how the numbers are worded
// (components/settings/AiUsageSection.tsx). Test: test:ai-usage-view.

export interface UsageTotals { calls: number; microUsd: number; unpricedCalls: number }
export interface FeatureRow extends UsageTotals { feature: string; name: string; dayMicroUsd: number }
export interface ModelRow extends UsageTotals { provider: string; model: string }
export interface AiUsageReport {
  available: boolean;
  day: UsageTotals;
  week: UsageTotals;
  month: UsageTotals;
  features: FeatureRow[];
  models: ModelRow[];
  limits: { dayUsd: number; monthUsd: number };
}

/** "$0.00", "less than 1¢" for something that isn't nothing, "$4.25", "$123". */
export function usd(microUsd: number): string {
  const amount = microUsd / 1_000_000;
  if (amount <= 0) return "$0.00";
  if (amount < 0.005) return "less than 1¢";
  return amount >= 100 ? `$${Math.round(amount).toLocaleString("en-US")}` : `$${amount.toFixed(2)}`;
}

/** A limit as typed in Railway: "$5", "$2.50". */
export function limitUsd(amount: number): string {
  return Number.isInteger(amount) ? `$${amount.toLocaleString("en-US")}` : `$${amount.toFixed(2)}`;
}

export function calls(count: number): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? "call" : "calls"}`;
}

/** How far a total is toward its line, 0–100 for a bar. */
export function towardLimit(microUsd: number, limit: number): number {
  if (!(limit > 0)) return 0;
  return Math.max(0, Math.min(100, Math.round((microUsd / (limit * 1_000_000)) * 100)));
}

export function overLimit(microUsd: number, limit: number): boolean {
  return limit > 0 && microUsd >= limit * 1_000_000;
}

/** A name with its first letter capitalised, for the start of a row ("the assistant" → "The assistant"). */
export function rowName(name: string): string {
  return name ? name[0]!.toUpperCase() + name.slice(1) : name;
}

/** The rows worth showing: anything that cost something or couldn't be priced, dearest first (the server's order). */
export function shownFeatures(rows: FeatureRow[]): FeatureRow[] {
  return rows.filter(row => row.calls > 0);
}

const PROVIDERS: Record<string, string> = { openai: "OpenAI", anthropic: "Anthropic" };
export function providerName(provider: string): string {
  return PROVIDERS[provider] ?? provider;
}
