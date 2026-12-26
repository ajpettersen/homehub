import { useState } from "react";
import { splitPointHistory } from "@/lib/pointHistoryView";
import { useQueryClient } from "@tanstack/react-query";
import {
  useGetPoints, getGetPointsQueryKey,
  useGetPointHistory, getGetPointHistoryQueryKey,
  useAdjustPoints,
  useTakeBackChorePoints,
  useCreateReward,
  useUpdateReward,
  useDeleteReward,
  useRedeemReward,
  useApproveRewardRequest,
  useDeclineRewardRequest,
  useSetPointValue,
  useMovePointsToWallet,
  useSetRewardGoal,
  getGetChoresQueryKey,
  getGetWalletsQueryKey,
  type ChildPoints,
  type Reward,
} from "@workspace/api-client-react";
import { AlertTriangle, Check, DollarSign, Gift, Minus, Pencil, Plus, Star, Trash2, Undo2, Wallet, X } from "lucide-react";
import { ConfirmActionDialog } from "@/components/ui/confirm-action-dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { PersonAvatar } from "@/components/PersonAvatar";

// Kids → Points: each kid's balance and history, the rewards parents set up,
// and requests kids made at the wall screen. Only parents change anything;
// the server checks that too.

function errorText(err: unknown, fallback: string) {
  const message = (err as { data?: { error?: unknown } } | null)?.data?.error;
  return typeof message === "string" && message ? message : fallback;
}

function pts(n: number) {
  return `${n.toLocaleString()} ${Math.abs(n) === 1 ? "star" : "stars"}`;
}

function dollars(cents: number) {
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** "$10" or "10.50" as cents; null when empty; undefined when it isn't an amount from $0.01 to $1,000. */
function centsFrom(text: string): number | null | undefined {
  const clean = text.trim().replace(/^\$/, "");
  if (!clean) return null;
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(clean)) return undefined;
  const cents = Math.round(Number(clean) * 100);
  return cents >= 1 && cents <= 100_000 ? cents : undefined;
}

const PAYS_ERROR = "Type a dollar amount up to $1,000, or leave it empty.";

const inputClass = "w-full bg-background border-2 border-border rounded-xl px-3 py-2 min-h-11 text-sm font-medium focus:outline-none focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all";
const primaryButton = "inline-flex items-center justify-center gap-2 min-h-11 px-4 rounded-xl bg-primary text-primary-foreground font-bold text-sm shadow-sm hover:bg-primary/90 transition-colors disabled:opacity-50";
const quietButton = "inline-flex items-center justify-center gap-2 min-h-11 px-4 rounded-xl bg-muted text-foreground font-bold text-sm hover:bg-foreground hover:text-background transition-colors disabled:opacity-50";
// Kid-card actions show only an icon when the card is too narrow for all three labels: keep them square then.
const kidActionButton = `${quietButton.replace("px-4", "px-3")} @max-[19.5rem]:w-11 @max-[19.5rem]:px-0`;

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-foreground/20 backdrop-blur-sm animate-in fade-in duration-200" role="dialog" aria-modal="true" aria-label={title}>
      <div className="bg-card w-full max-w-md rounded-[2rem] shadow-2xl border-2 border-border overflow-hidden animate-in zoom-in-95 duration-300">
        <div className="px-6 py-4 border-b border-border/50 flex items-center justify-between gap-3 bg-muted/30">
          <h2 className="font-serif text-xl font-bold text-foreground min-w-0 break-words">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="w-11 h-11 shrink-0 rounded-full flex items-center justify-center hover:bg-muted text-muted-foreground transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-6">{children}</div>
      </div>
    </div>
  );
}

function AdjustModal({ kid, onClose, onDone }: { kid: ChildPoints; onClose: () => void; onDone: () => void }) {
  const adjust = useAdjustPoints();
  const [direction, setDirection] = useState<"add" | "remove">("add");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const n = Number(amount);
  const valid = Number.isInteger(n) && n > 0 && note.trim().length > 0;

  return (
    <Modal title={`Adjust ${kid.name}'s stars`} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={e => {
          e.preventDefault();
          if (!valid) return;
          setError("");
          adjust.mutate(
            { memberId: kid.memberId, data: { points: direction === "add" ? n : -n, note: note.trim() } },
            { onSuccess: onDone, onError: err => setError(errorText(err, "Couldn't save. Please try again.")) },
          );
        }}
      >
        <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted/60 p-1" role="radiogroup" aria-label="Add or remove">
          {(["add", "remove"] as const).map(d => (
            <button
              key={d}
              type="button"
              role="radio"
              aria-checked={direction === d}
              onClick={() => setDirection(d)}
              className={`flex min-h-11 items-center justify-center gap-2 rounded-lg text-sm font-bold transition-colors ${direction === d ? "bg-card text-foreground shadow-sm" : "text-muted-foreground"}`}
            >
              {d === "add" ? <Plus className="w-4 h-4" /> : <Minus className="w-4 h-4" />} {d === "add" ? "Add" : "Remove"}
            </button>
          ))}
        </div>
        <label className="block">
          <span className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2 block">Stars</span>
          <input type="number" min="1" step="1" inputMode="numeric" required value={amount} onChange={e => setAmount(e.target.value)} className={inputClass} placeholder="e.g. 20" />
        </label>
        <label className="block">
          <span className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2 block">Note (they'll see it in their history)</span>
          <input required maxLength={200} value={note} onChange={e => setNote(e.target.value)} className={inputClass} placeholder="e.g. Helped with groceries" />
        </label>
        {error && <p className="text-sm font-medium text-destructive">{error}</p>}
        <button type="submit" disabled={!valid || adjust.isPending} className={`${primaryButton} w-full`}>
          {adjust.isPending ? "Saving…" : direction === "add" ? `Add ${n > 0 ? pts(n) : "stars"}` : `Remove ${n > 0 ? pts(n) : "stars"}`}
        </button>
      </form>
    </Modal>
  );
}

function GiveRewardModal({ kid, rewards, onClose, onDone }: { kid: ChildPoints; rewards: Reward[]; onClose: () => void; onDone: () => void }) {
  const redeem = useRedeemReward();
  const [error, setError] = useState("");
  return (
    <Modal title={`Give ${kid.name} a reward`} onClose={onClose}>
      <p className="text-sm text-muted-foreground mb-4">{kid.name} has {pts(kid.balance)}. The stars are spent now.</p>
      {rewards.length === 0 ? (
        <p className="text-sm text-muted-foreground">Add a reward first.</p>
      ) : (
        <ul className="space-y-2">
          {rewards.map(reward => {
            const affordable = kid.balance >= reward.cost;
            return (
              <li key={reward.id}>
                <button
                  disabled={!affordable || redeem.isPending}
                  onClick={() => {
                    setError("");
                    redeem.mutate(
                      { id: reward.id, data: { memberId: kid.memberId } },
                      { onSuccess: onDone, onError: err => setError(errorText(err, "Couldn't give that reward. Please try again.")) },
                    );
                  }}
                  className="w-full flex items-center justify-between gap-3 min-h-12 px-4 rounded-xl border-2 border-border bg-background text-left hover:border-primary transition-colors disabled:opacity-50 disabled:hover:border-border"
                >
                  <span className="min-w-0 text-left">
                    <span className="block font-bold text-foreground break-words">{reward.title}</span>
                    {reward.walletCents !== null && <span className="block text-xs text-muted-foreground">Pays {dollars(reward.walletCents)} into the wallet</span>}
                  </span>
                  <span className="shrink-0 text-sm font-bold tabular-nums text-muted-foreground">{pts(reward.cost)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {error && <p className="mt-3 text-sm font-medium text-destructive">{error}</p>}
    </Modal>
  );
}

/** A parent moves some of a kid's points into their wallet, at the household's value per point. */
function MoveToWalletModal({ kid, centsPerPoint, onClose, onDone }: { kid: ChildPoints; centsPerPoint: number; onClose: () => void; onDone: () => void }) {
  const move = useMovePointsToWallet();
  const available = Math.max(0, kid.balance - kid.pendingPoints);
  const [amount, setAmount] = useState(String(available));
  const [error, setError] = useState("");
  const n = Number(amount);
  const valid = Number.isInteger(n) && n >= 1 && n <= available;
  return (
    <Modal title={`Move ${kid.name}'s stars to their wallet`} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={e => {
          e.preventDefault();
          if (!valid) return;
          setError("");
          move.mutate(
            { memberId: kid.memberId, data: { points: n } },
            { onSuccess: onDone, onError: err => setError(errorText(err, "Couldn't move those stars. Please try again.")) },
          );
        }}
      >
        <p className="text-sm text-muted-foreground">
          {pts(available)} can move{kid.pendingPoints > 0 ? ` (${pts(kid.pendingPoints)} are held for rewards ${kid.name} asked for)` : ""}.
          Each star is worth {dollars(centsPerPoint)}. This is a record in the wallet, not a payment.
        </p>
        <div>
          <label htmlFor="move-points" className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2 block">Stars to move</label>
          <input id="move-points" type="number" inputMode="numeric" min="1" max={available} step="1" value={amount} onChange={e => setAmount(e.target.value)} className={inputClass} />
        </div>
        {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
        <button type="submit" disabled={!valid || move.isPending} className={`${primaryButton} w-full`}>
          {move.isPending ? "Moving…" : valid ? `Move ${pts(n)} → ${dollars(n * centsPerPoint)}` : "Move to wallet"}
        </button>
      </form>
    </Modal>
  );
}

/** Parents: whether points are worth money, and how much. */
function PointValue({ centsPerPoint, onSaved }: { centsPerPoint: number | null; onSaved: () => void }) {
  const save = useSetPointValue();
  const [draft, setDraft] = useState(centsPerPoint ? (centsPerPoint / 100).toFixed(2) : "");
  const [error, setError] = useState("");
  const cents = Math.round(Number(draft) * 100);
  const valid = draft.trim() !== "" && Number.isFinite(cents) && cents >= 1 && cents <= 1000;
  const submit = (value: number | null) => {
    setError("");
    save.mutate({ data: { centsPerPoint: value } }, {
      onSuccess: () => { if (value === null) setDraft(""); onSaved(); },
      onError: err => setError(errorText(err, "Couldn't save. Please try again.")),
    });
  };
  return (
    <section className="bg-card border-2 border-border p-5 rounded-3xl shadow-sm" aria-labelledby="point-value-heading">
      <h2 id="point-value-heading" className="font-serif text-xl font-bold text-foreground flex items-center gap-2">
        <DollarSign className="w-5 h-5 text-green-600" aria-hidden="true" /> Stars to allowance
      </h2>
      <p className="text-sm text-muted-foreground mt-1">
        {centsPerPoint
          ? `Each star is worth ${dollars(centsPerPoint)}. Use "To wallet" on a kid to move stars into their allowance wallet.`
          : "Give stars a dollar value to let kids turn stars into allowance. You decide when stars move."}
      </p>
      <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); if (valid) submit(cents); }}>
        <div className="w-28 sm:w-40">
          <label htmlFor="point-value" className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2 block">1 star =</label>
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground font-bold">$</span>
            <input id="point-value" type="number" inputMode="decimal" min="0.01" max="10" step="0.01" placeholder="0.05" value={draft} onChange={e => setDraft(e.target.value)} className={`${inputClass} pl-7`} />
          </div>
        </div>
        <button type="submit" disabled={!valid || save.isPending || cents === centsPerPoint} className={primaryButton}>
          <Check className="w-4 h-4" /> Save
        </button>
        {centsPerPoint !== null && (
          <button type="button" disabled={save.isPending} onClick={() => submit(null)} className={quietButton}>Turn off</button>
        )}
      </form>
      {error && <p role="alert" className="mt-2 text-sm font-semibold text-destructive">{error}</p>}
    </section>
  );
}

function History({ memberId, isParent, onTakeBack }: { memberId: string; isParent: boolean; onTakeBack: (id: string, description: string, points: number) => void }) {
  const { data, isLoading, isError } = useGetPointHistory(memberId, { query: { queryKey: getGetPointHistoryQueryKey(memberId) } });
  const [showAll, setShowAll] = useState(false);
  const [showTesting, setShowTesting] = useState(false);
  if (isLoading) return <div className="mt-4 h-16 rounded-xl hh-bone" />;
  if (isError) return <p className="mt-4 border-t border-border pt-3 text-sm text-destructive">Couldn't load history.</p>;
  if (!data?.length) return <p className="mt-4 border-t border-border pt-3 text-sm text-muted-foreground">No stars yet. Checking off chores earns them.</p>;
  // Testing ("Test", then "Back to normal") is folded away, never deleted.
  const { shown, testing, testingNet } = splitPointHistory(data);
  const rows = showAll ? shown : shown.slice(0, 5);
  const anyTakeBack = isParent && [...rows, ...(showTesting ? testing : [])].some(row => row.canTakeBack);
  const renderRow = (row: typeof data[number], test = false) => (
    <li key={row.id} className={`flex items-center justify-between gap-3 py-2.5 ${test ? "opacity-70" : ""}`}>
      <div className="min-w-0">
        <p className={`text-sm font-semibold truncate ${row.type === "chore_undo" || test ? "text-muted-foreground" : "text-foreground"}`}>
          {row.type === "reward" ? `Reward: ${row.description}`
            // A take-back of a dropped or unfinished bonus chore's cost gives the stars back.
            : row.type === "chore_undo" ? `${row.points > 0 ? "Given back" : "Taken back"}: ${row.description}` : row.description}
        </p>
        <p className="text-xs text-muted-foreground">
          {new Date(row.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
          {row.type === "adjustment" ? " · by a parent" : row.type === "wallet" ? " · to wallet" : row.type === "grab_cost" ? " · bonus chore" : ""}
          {test ? " · testing" : ""}
        </p>
      </div>
      <div className="flex items-center gap-1 shrink-0">
        <span className={`text-sm font-bold tabular-nums ${row.points < 0 ? "text-destructive" : "text-green-600 dark:text-green-500"}`}>
          {row.points > 0 ? "+" : "−"}{Math.abs(row.points).toLocaleString()}
        </span>
        {isParent && row.canTakeBack && (
          <button
            onClick={() => onTakeBack(row.id, row.description, row.points)}
            className="w-11 h-11 flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            aria-label={row.points < 0 ? `Give back stars for ${row.description}` : `Take back stars for ${row.description}`}
            title={row.points < 0 ? "Give back" : "Take back"}
          >
            <Undo2 className="w-4 h-4" />
          </button>
        )}
        {anyTakeBack && !row.canTakeBack && <span className="w-11 shrink-0" aria-hidden="true" />}
      </div>
    </li>
  );
  return (
    <>
      {shown.length === 0 ? (
        <p className="mt-4 border-t border-border pt-3 text-sm text-muted-foreground">No stars yet. Checking off chores earns them.</p>
      ) : (
        <ul className="mt-4 divide-y divide-border border-t border-border">
          {rows.map(item => renderRow(item))}
        </ul>
      )}
      {shown.length > 5 && (
        <button onClick={() => setShowAll(v => !v)} className="mt-1 min-h-11 text-sm font-bold text-primary hover:underline">
          {showAll ? "Show less" : `Show all ${shown.length}`}
        </button>
      )}
      {testing.length > 0 && (
        <div className="mt-1">
          <button
            onClick={() => setShowTesting(v => !v)}
            aria-expanded={showTesting}
            className="min-h-11 text-left text-xs font-semibold text-muted-foreground hover:text-foreground hover:underline"
          >
            {showTesting ? "Hide testing" : `${testing.length} testing ${testing.length === 1 ? "entry" : "entries"} hidden`}
            {testingNet !== 0 ? ` (${testingNet > 0 ? "+" : "−"}${Math.abs(testingNet).toLocaleString()} in the total)` : ""}
          </button>
          {showTesting && <ul className="divide-y divide-border border-t border-border">{testing.map(item => renderRow(item, true))}</ul>}
        </div>
      )}
    </>
  );
}

/**
 * A reward's name, stars and, for a money reward, the dollars approving it puts in the kid's wallet.
 * The name has a line to itself until 1024 px: beside the sidebar on a tablet, one line left it 68 px.
 */
function RewardFields({ title, cost, pays, onTitle, onCost, onPays, adding = false }: {
  title: string; cost: string; pays: string;
  onTitle: (value: string) => void; onCost: (value: string) => void; onPays: (value: string) => void;
  adding?: boolean;
}) {
  return (
    <>
      <label className="flex-1 min-w-0 sm:basis-full lg:basis-0 text-xs font-bold text-muted-foreground">
        Reward
        <input aria-label={adding ? "New reward name" : "Reward name"} required maxLength={60} value={title} onChange={e => onTitle(e.target.value)} className={`${inputClass} mt-1 text-foreground`} placeholder="e.g. 30 min screen time" />
      </label>
      <div className="flex gap-2">
        <label className="flex-1 sm:flex-none sm:w-24 text-xs font-bold text-muted-foreground">
          Stars
          <input aria-label="Cost in stars" type="number" min="1" max="100000" step="1" required value={cost} onChange={e => onCost(e.target.value)} className={`${inputClass} mt-1 text-foreground`} />
        </label>
        <label className="flex-1 sm:flex-none sm:w-28 text-xs font-bold text-muted-foreground">
          Pays wallet $
          <input aria-label="Dollars it pays into the kid's wallet (optional)" inputMode="decimal" maxLength={8} value={pays} onChange={e => onPays(e.target.value)} className={`${inputClass} mt-1 text-foreground`} placeholder="None" />
        </label>
      </div>
    </>
  );
}

function RewardRow({ reward, isParent, onDelete }: { reward: Reward; isParent: boolean; onDelete: () => void }) {
  const queryClient = useQueryClient();
  const update = useUpdateReward();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(reward.title);
  const [cost, setCost] = useState(String(reward.cost));
  const savedPays = reward.walletCents === null ? "" : (reward.walletCents / 100).toFixed(2);
  const [pays, setPays] = useState(savedPays);
  const [error, setError] = useState("");

  if (editing) {
    return (
      <li className="py-3">
        <form
          className="flex flex-col sm:flex-row sm:flex-wrap sm:items-end gap-2"
          onSubmit={e => {
            e.preventDefault();
            const walletCents = centsFrom(pays);
            if (walletCents === undefined) { setError(PAYS_ERROR); return; }
            setError("");
            update.mutate(
              { id: reward.id, data: { title: title.trim(), cost: Number(cost), walletCents } },
              {
                onSuccess: () => {
                  setEditing(false);
                  void queryClient.invalidateQueries({ queryKey: getGetPointsQueryKey() });
                },
                onError: err => setError(errorText(err, "Couldn't save. Please try again.")),
              },
            );
          }}
        >
          <RewardFields title={title} cost={cost} pays={pays} onTitle={setTitle} onCost={setCost} onPays={setPays} />
          <div className="flex gap-2">
            <button type="submit" disabled={update.isPending} className={`${primaryButton} flex-1 sm:flex-none`} aria-label="Save reward"><Check className="w-4 h-4" /></button>
            <button type="button" onClick={() => { setEditing(false); setTitle(reward.title); setCost(String(reward.cost)); setPays(savedPays); setError(""); }} className={`${quietButton} flex-1 sm:flex-none`} aria-label="Cancel"><X className="w-4 h-4" /></button>
          </div>
        </form>
        {error && <p className="mt-2 text-sm font-medium text-destructive">{error}</p>}
      </li>
    );
  }
  return (
    <li className="flex items-center justify-between gap-3 py-2">
      <div className="flex items-center gap-3 min-w-0">
        <Gift className="w-4 h-4 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0">
          <p className="font-semibold text-foreground break-words">{reward.title}</p>
          {/* On a phone the stars go under the name, so the name isn't squeezed between them and the buttons. */}
          {isParent && <p className="text-xs font-bold tabular-nums text-muted-foreground sm:hidden">{pts(reward.cost)}</p>}
          {reward.walletCents !== null && <p className="text-xs text-muted-foreground">Pays {dollars(reward.walletCents)} into the wallet</p>}
        </div>
      </div>
      <div className="flex items-center gap-1 shrink-0">
        <span className={`text-sm font-bold tabular-nums text-muted-foreground mr-1 ${isParent ? "hidden sm:inline" : ""}`}>{pts(reward.cost)}</span>
        {isParent && (
          <>
            <button onClick={() => { setPays(savedPays); setEditing(true); }} className="w-11 h-11 flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors" aria-label={`Edit ${reward.title}`}>
              <Pencil className="w-4 h-4" />
            </button>
            <button onClick={onDelete} className="w-11 h-11 flex items-center justify-center rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors" aria-label={`Delete ${reward.title}`}>
              <Trash2 className="w-4 h-4" />
            </button>
          </>
        )}
      </div>
    </li>
  );
}

function AddReward() {
  const queryClient = useQueryClient();
  const create = useCreateReward();
  const [title, setTitle] = useState("");
  const [cost, setCost] = useState("");
  const [pays, setPays] = useState("");
  // Until a parent types an amount, naming a reward "$10" fills it in, so it isn't left as one that pays nothing.
  const [paysTyped, setPaysTyped] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      className="mt-3 flex flex-col sm:flex-row sm:flex-wrap sm:items-end gap-2"
      onSubmit={e => {
        e.preventDefault();
        const walletCents = centsFrom(pays);
        if (walletCents === undefined) { setError(PAYS_ERROR); return; }
        setError("");
        create.mutate(
          { data: { title: title.trim(), cost: Number(cost), walletCents } },
          {
            onSuccess: () => {
              setTitle("");
              setCost("");
              setPays("");
              setPaysTyped(false);
              void queryClient.invalidateQueries({ queryKey: getGetPointsQueryKey() });
            },
            onError: err => setError(errorText(err, "Couldn't add that reward. Please try again.")),
          },
        );
      }}
    >
      <RewardFields
        adding
        title={title}
        cost={cost}
        pays={pays}
        onTitle={value => {
          setTitle(value);
          if (!paysTyped) setPays(/^\s*\$/.test(value) && centsFrom(value) ? value.trim().slice(1) : "");
        }}
        onCost={setCost}
        onPays={value => { setPaysTyped(true); setPays(value); }}
      />
      <button type="submit" disabled={create.isPending || !title.trim() || !cost} className={primaryButton}>
        <Plus className="w-4 h-4" /> Add
      </button>
      {error && <p className="text-sm font-medium text-destructive sm:basis-full">{error}</p>}
    </form>
  );
}

/**
 * What a kid is saving for, with a bar (balance less what's already asked
 * for, out of the reward's cost). The kid picks it in their own view, a
 * parent for anyone; asking for it is the same request as at the wall screen.
 */
function SavingFor({ kid, rewards, onSaved }: { kid: ChildPoints; rewards: Reward[]; onSaved: () => void }) {
  const setGoal = useSetRewardGoal();
  const [error, setError] = useState<string | null>(null);
  const goal = kid.goal;
  const available = Math.max(0, kid.balance - kid.pendingPoints);
  const progress = goal ? Math.min(1, available / goal.cost) : 0;
  if (!goal && rewards.length === 0) return null;
  return (
    <div className="mt-3 rounded-2xl bg-amber-50 dark:bg-amber-500/10 p-3">
      {goal && (
        <>
          <p className="text-sm font-semibold text-foreground flex items-center gap-1.5 min-w-0">
            <Gift className="w-4 h-4 text-amber-500 shrink-0" aria-hidden="true" />
            <span className="truncate">Saving for {goal.title}</span>
          </p>
          <div className="mt-2 flex items-center gap-2">
            <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-black/10 dark:bg-white/15" role="progressbar" aria-valuemin={0} aria-valuemax={goal.cost} aria-valuenow={Math.min(available, goal.cost)} aria-label={`${goal.title} progress`}>
              <div className={`h-full rounded-full ${progress >= 1 ? "bg-emerald-500" : "bg-amber-400"}`} style={{ width: `${Math.round(progress * 100)}%` }} />
            </div>
            <span className="shrink-0 text-xs font-semibold tabular-nums text-muted-foreground">{Math.min(available, goal.cost).toLocaleString()} of {goal.cost.toLocaleString()}</span>
          </div>
          {progress >= 1 && <p className="mt-1 text-xs text-muted-foreground">Enough saved: ask for it at the wall screen.</p>}
        </>
      )}
      <label className={`${goal ? "mt-2" : ""} flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-semibold text-muted-foreground`}>
        <span className="shrink-0">{goal ? "Change" : "Saving for"}</span>
        <NativeSelect
          value={goal?.rewardId ?? ""}
          disabled={setGoal.isPending}
          onChange={event => {
            setError(null);
            setGoal.mutate({ memberId: kid.memberId, data: { rewardId: event.target.value || null } }, {
              onSuccess: onSaved,
              onError: err => setError(errorText(err, "Couldn't save. Please try again.")),
            });
          }}
          className="flex-[1_1_9rem]"
          aria-label={`What ${kid.name} is saving for`}
        >
          <option value="">Nothing yet</option>
          {rewards.map(reward => <option key={reward.id} value={reward.id}>{reward.title} ({pts(reward.cost)})</option>)}
        </NativeSelect>
      </label>
      {error && <p className="mt-1 text-xs font-medium text-destructive">{error}</p>}
    </div>
  );
}

export function KidsPoints({ isParent, activeMemberId }: { isParent: boolean; activeMemberId: string | null }) {
  const queryClient = useQueryClient();
  const { data, isLoading, isError, refetch } = useGetPoints({ query: { queryKey: getGetPointsQueryKey() } });
  const approve = useApproveRewardRequest();
  const decline = useDeclineRewardRequest();
  const takeBack = useTakeBackChorePoints();
  const deleteReward = useDeleteReward();

  const [adjusting, setAdjusting] = useState<ChildPoints | null>(null);
  const [giving, setGiving] = useState<ChildPoints | null>(null);
  const [cashing, setCashing] = useState<ChildPoints | null>(null);
  const [takingBack, setTakingBack] = useState<{ id: string; memberId: string; description: string; points: number } | null>(null);
  const [deleting, setDeleting] = useState<Reward | null>(null);
  const [requestErrors, setRequestErrors] = useState<Record<string, string>>({});
  const [dialogError, setDialogError] = useState<string | null>(null);

  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: getGetPointsQueryKey() });
    void queryClient.invalidateQueries({ predicate: q => typeof q.queryKey[0] === "string" && (q.queryKey[0] as string).startsWith("/api/points/") });
    // Approving or giving a money reward pays the wallet.
    void queryClient.invalidateQueries({ queryKey: getGetWalletsQueryKey() });
  };

  if (isLoading) {
    return (
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
        <div className="h-40 rounded-3xl hh-bone" />
        <div className="h-40 rounded-3xl hh-bone" />
      </div>
    );
  }
  if (isError || !data) {
    return (
      <div className="rounded-3xl border-2 border-destructive/20 bg-destructive/5 p-4 flex items-center gap-3">
        <AlertTriangle className="text-destructive w-5 h-5 shrink-0" />
        <p className="text-sm font-medium text-destructive flex-1">Failed to load stars.</p>
        <button onClick={() => void refetch()} className="text-xs min-h-11 px-3 font-bold border border-destructive/30 rounded-lg hover:bg-destructive/10">Retry</button>
      </div>
    );
  }

  const kids = isParent ? data.kids : data.kids.filter(kid => kid.memberId === activeMemberId);
  const requests = isParent ? data.pendingRequests : data.pendingRequests.filter(r => r.memberId === activeMemberId);

  const decide = (id: string, action: "approve" | "decline") => {
    setRequestErrors(prev => ({ ...prev, [id]: "" }));
    const mutation = action === "approve" ? approve : decline;
    mutation.mutate({ id }, {
      onSuccess: refreshAll,
      onError: err => setRequestErrors(prev => ({ ...prev, [id]: errorText(err, "Couldn't save. Please try again.") })),
    });
  };

  return (
    <div className="space-y-6">
      {/* Waiting requests */}
      {requests.length > 0 && (
        <section className="rounded-3xl border-2 border-primary/40 bg-primary/5 p-5" aria-labelledby="reward-requests-heading">
          <h2 id="reward-requests-heading" className="font-serif text-xl font-bold text-foreground flex items-center gap-2">
            <Gift className="w-5 h-5 text-primary" /> {isParent ? "Reward requests" : "Waiting for a parent"}
          </h2>
          <ul className="mt-3 divide-y divide-primary/15">
            {requests.map(request => {
              const busy = (approve.isPending && approve.variables?.id === request.id) || (decline.isPending && decline.variables?.id === request.id);
              return (
                <li key={request.id} className="py-3">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-bold text-foreground line-clamp-2 break-words">{isParent ? `${request.memberName}: ${request.title}` : request.title}</p>
                      <p className="text-xs text-muted-foreground">
                        {pts(request.cost)} · asked {new Date(request.createdAt).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })}
                        {request.source === "screen" ? " at the wall screen" : ""}
                      </p>
                      {request.walletCents !== null && (
                        <p className="text-xs text-muted-foreground">
                          {isParent ? `Approving adds ${dollars(request.walletCents)} to ${request.memberName}'s wallet` : `${dollars(request.walletCents)} goes in your wallet once it's approved`}
                        </p>
                      )}
                    </div>
                    {isParent && (
                      <div className="flex gap-2 shrink-0">
                        <button disabled={busy} onClick={() => decide(request.id, "approve")} className={`${primaryButton} flex-1 sm:flex-none`}>
                          <Check className="w-4 h-4" /> Approve
                        </button>
                        <button disabled={busy} onClick={() => decide(request.id, "decline")} className={`${quietButton} flex-1 sm:flex-none border-2 border-border`}>
                          <X className="w-4 h-4" /> Decline
                        </button>
                      </div>
                    )}
                  </div>
                  {requestErrors[request.id] && <p className="mt-2 text-sm font-medium text-destructive">{requestErrors[request.id]}</p>}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Balances */}
      {kids.length === 0 ? (
        <div className="py-16 flex flex-col items-center justify-center bg-card rounded-[2rem] border-2 border-dashed border-border text-center px-4">
          <Star className="w-12 h-12 text-muted-foreground/30 mb-3" />
          <h3 className="font-serif text-2xl font-bold text-foreground mb-2">No stars yet</h3>
          <p className="text-muted-foreground">Kids in the family earn stars by checking off their chores.</p>
        </div>
      ) : (
        // Like the wallets: three across on wide screens (more wrap onto the next row), two on a tablet, one on phones.
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 lg:gap-4 items-start">
          {kids.map(kid => (
            <section key={kid.memberId} className="@container min-w-0 bg-card border-2 border-border p-4 lg:p-5 rounded-3xl shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0 flex-1 basis-36">
                  <PersonAvatar memberId={kid.memberId} name={kid.name} color={kid.color} label={kid.name.charAt(0)} className="w-12 h-12 shrink-0 font-bold text-lg shadow-sm" decorative />
                  <h3 className="font-bold text-foreground truncate">{isParent ? kid.name : "My Stars"}</h3>
                </div>
                {isParent && (
                  <div className="flex gap-2 shrink-0">
                    <button onClick={() => setGiving(kid)} className={kidActionButton} aria-label={`Give ${kid.name} a reward`}>
                      <Gift className="w-4 h-4" /> <span className="hidden @[19.5rem]:inline">Reward</span>
                    </button>
                    <button onClick={() => setAdjusting(kid)} className={kidActionButton} aria-label={`Adjust stars for ${kid.name}`}>
                      <Plus className="w-4 h-4" /> <span className="hidden @[19.5rem]:inline">Adjust</span>
                    </button>
                    {data.centsPerPoint !== null && (
                      <button
                        onClick={() => setCashing(kid)}
                        disabled={kid.balance - kid.pendingPoints < 1}
                        className={kidActionButton}
                        aria-label={`Move ${kid.name}'s stars to their wallet`}
                      >
                        <Wallet className="w-4 h-4" /> <span className="hidden @[19.5rem]:inline">To wallet</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
              <p className={`mt-3 font-serif text-3xl @[17rem]:text-4xl font-bold tabular-nums flex items-center gap-2 ${kid.balance < 0 ? "text-destructive" : "text-foreground"}`}>
                <Star className="w-7 h-7 text-amber-500 fill-amber-400 shrink-0" aria-hidden="true" />
                {pts(kid.balance)}
              </p>
              {kid.pendingPoints > 0 && (
                <p className="mt-1 text-sm text-muted-foreground">{pts(kid.pendingPoints)} asked for, waiting for a parent</p>
              )}
              {data.centsPerPoint !== null && kid.balance > 0 && (
                <p className="mt-1 text-sm text-muted-foreground">Worth {dollars(kid.balance * data.centsPerPoint)} in allowance</p>
              )}
              <SavingFor kid={kid} rewards={data.rewards} onSaved={refreshAll} />
              <History
                memberId={kid.memberId}
                isParent={isParent}
                onTakeBack={(id, description, points) => {
                  setDialogError(null);
                  setTakingBack({ id, memberId: kid.memberId, description, points });
                }}
              />
            </section>
          ))}
        </div>
      )}

      {isParent && <PointValue key={String(data.centsPerPoint)} centsPerPoint={data.centsPerPoint} onSaved={refreshAll} />}

      {/* Rewards */}
      <section className="bg-card border-2 border-border p-5 rounded-3xl shadow-sm" aria-labelledby="rewards-heading">
        <h2 id="rewards-heading" className="font-serif text-xl font-bold text-foreground flex items-center gap-2">
          <Gift className="w-5 h-5 text-primary" aria-hidden="true" /> Rewards
        </h2>
        <p className="text-sm text-muted-foreground mt-1">
          {isParent
            ? "What stars can buy. Kids can ask for these at the wall screen; nothing is spent until you approve. One with a wallet amount pays the kid's wallet when you do."
            : "What your stars can buy. Ask for one at the wall screen."}
        </p>
        {data.rewards.length > 0 ? (
          <ul className="mt-3 divide-y divide-border border-t border-border">
            {data.rewards.map(reward => (
              <RewardRow key={reward.id} reward={reward} isParent={isParent} onDelete={() => { setDialogError(null); setDeleting(reward); }} />
            ))}
          </ul>
        ) : (
          <p className="mt-3 border-t border-border pt-3 text-sm text-muted-foreground">No rewards yet.</p>
        )}
        {isParent && <AddReward />}
      </section>

      {adjusting && <AdjustModal kid={adjusting} onClose={() => setAdjusting(null)} onDone={() => { setAdjusting(null); refreshAll(); }} />}
      {cashing && data.centsPerPoint !== null && (
        <MoveToWalletModal
          kid={cashing}
          centsPerPoint={data.centsPerPoint}
          onClose={() => setCashing(null)}
          onDone={() => {
            setCashing(null);
            refreshAll();
            void queryClient.invalidateQueries({ queryKey: getGetWalletsQueryKey() });
          }}
        />
      )}
      {giving && <GiveRewardModal kid={giving} rewards={data.rewards} onClose={() => setGiving(null)} onDone={() => { setGiving(null); refreshAll(); }} />}

      <ConfirmActionDialog
        open={!!takingBack}
        onOpenChange={open => !open && setTakingBack(null)}
        title={takingBack && takingBack.points < 0 ? "Give back these stars?" : "Take back these stars?"}
        description={takingBack ? takingBack.points < 0
          // A dropped or unfinished up-for-grabs chore's cost (api-server lib/choreGrabs.ts).
          ? `Gives back the ${pts(-takingBack.points)} lost here: ${takingBack.description}.`
          : takingBack.description.startsWith("At the wall screen")
          // Stars a parent gave at the wall screen (api-server lib/kioskStars.ts).
          ? `Removes the ${pts(takingBack.points)} given ${takingBack.description.charAt(0).toLowerCase()}${takingBack.description.slice(1)}.`
          : `Removes ${pts(takingBack.points)} for "${takingBack.description}". If it's still today's check-off, the chore goes back on the list.` : ""}
        confirmLabel={takingBack && takingBack.points < 0 ? "Give back" : "Take back"}
        destructive={!takingBack || takingBack.points > 0}
        pending={takeBack.isPending}
        error={dialogError}
        onConfirm={() => {
          if (!takingBack) return;
          takeBack.mutate({ id: takingBack.id }, {
            onSuccess: () => {
              setTakingBack(null);
              refreshAll();
              void queryClient.invalidateQueries({ queryKey: getGetChoresQueryKey() });
            },
            onError: err => setDialogError(errorText(err, "Couldn't take those stars back. Please try again.")),
          });
        }}
      />
      <ConfirmActionDialog
        open={!!deleting}
        onOpenChange={open => !open && setDeleting(null)}
        title="Delete reward?"
        description={deleting ? `"${deleting.title}" comes off the list. Requests already made for it can still be approved or declined.` : ""}
        confirmLabel="Delete reward"
        destructive
        pending={deleteReward.isPending}
        error={dialogError}
        onConfirm={() => {
          if (!deleting) return;
          deleteReward.mutate({ id: deleting.id }, {
            onSuccess: () => { setDeleting(null); refreshAll(); },
            onError: err => setDialogError(errorText(err, "Couldn't delete that reward. Please try again.")),
          });
        }}
      />
    </div>
  );
}
