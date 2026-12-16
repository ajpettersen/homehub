import { useEffect, useRef, useState } from "react";
import { mainHome } from "@/lib/mainHome";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { CheckSquare, ListPlus, ShoppingCart, X } from "lucide-react";
import { SitterButton, SitterError, useSitterSwitch } from "@/components/home/HomeSitterSwitch";
import {
  getGetGroceryItemsQueryKey, getGetGroceryListsQueryKey, getGetTodoItemsQueryKey, getGetTodoListsQueryKey,
  useAddGroceryItem, useAddTodoItem, useCreateTodoList, useGetGroceryLists, useGetTodoLists,
  useGetProperties, getGetPropertiesQueryKey,
} from "@workspace/api-client-react";
import { mainShoppingList, shoppingListLabel } from "@/lib/shoppingLists";

type Action = "grocery" | "todo" | "list";
interface Done { text: string; href: string }

/**
 * Home's quick actions (owner, 2026-12-14: Home is for making lists and
 * notifications): add to the grocery list, add a to-do, start a new to-do
 * list, without leaving Home. Each opens one small form in place; the full
 * lists stay on Kitchen and Tasks. Parents also get the one-tap babysitter
 * switch (HomeSitterSwitch.tsx).
 */
export function HomeQuickActions({ grocery, todos, className = "" }: { grocery: boolean; todos: boolean; className?: string }) {
  const [open, setOpen] = useState<Action | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const actions: { id: Action; label: string; Icon: typeof ShoppingCart; on: boolean }[] = [
    { id: "grocery", label: "Add to grocery list", Icon: ShoppingCart, on: grocery },
    { id: "todo", label: "Add a to-do", Icon: CheckSquare, on: todos },
    { id: "list", label: "New list", Icon: ListPlus, on: todos },
  ];
  const shown = actions.filter(action => action.on);
  const sitter = useSitterSwitch();
  if (shown.length === 0 && !sitter.available) return null;
  const close = () => setOpen(null);
  return (
    <section className={`space-y-2 ${className}`} aria-label="Quick actions">
      <div className="flex flex-wrap gap-2">
        {shown.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => { setDone(null); setOpen(current => (current === id ? null : id)); }}
            aria-expanded={open === id}
            className={`inline-flex min-h-11 flex-auto items-center justify-center gap-1.5 rounded-full border px-3.5 text-sm font-medium transition-colors sm:min-h-10 sm:flex-none ${
              open === id ? "border-primary bg-primary text-primary-foreground" : "border-border/70 bg-card/70 text-muted-foreground hover:border-primary/40 hover:text-foreground"
            }`}
          >
            <Icon className="h-4 w-4" aria-hidden /> {label}
          </button>
        ))}
        {sitter.available && <SitterButton sitter={sitter} />}
      </div>
      {sitter.available && <SitterError sitter={sitter} />}
      {open === "grocery" && <GroceryForm onClose={close} onDone={setDone} />}
      {open === "todo" && <TodoForm onClose={close} onDone={setDone} />}
      {open === "list" && <NewListForm onClose={close} onDone={result => { close(); setDone(result); }} />}
      {done && (
        <p className="flex min-h-10 flex-wrap items-center gap-x-2 rounded-xl bg-muted px-4 py-2 text-sm text-foreground" role="status">
          {done.text}
          <Link href={done.href} className="font-semibold text-primary hover:underline">Open</Link>
        </p>
      )}
    </section>
  );
}

interface FormProps { onClose: () => void; onDone: (result: Done) => void }

function CloseButton({ onClose }: { onClose: () => void }) {
  return (
    <button type="button" onClick={onClose} aria-label="Close" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted">
      <X className="h-4 w-4" />
    </button>
  );
}

/** Nothing to add to yet: one line pointing at where to start. */
function EmptyLine({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-3 rounded-2xl border border-border bg-card pl-4 text-sm text-muted-foreground">
      <span>{children}</span>
      <CloseButton onClose={onClose} />
    </div>
  );
}

/** One line: a text box, a list picker when there's more than one list, Add, close. */
function QuickForm({ label, placeholder, busy, error, lists, listId, setListId, onSubmit, onClose }: {
  label: string;
  placeholder: string;
  busy: boolean;
  error: string;
  lists?: { id: string; name: string }[];
  listId?: string;
  setListId?: (id: string) => void;
  onSubmit: (text: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  return (
    <form
      className="flex flex-wrap items-center gap-2 rounded-2xl border border-border bg-card p-2"
      onSubmit={event => {
        event.preventDefault();
        const value = text.trim();
        if (!value || busy) return;
        void onSubmit(value).then(ok => {
          if (!ok) return;
          setText("");
          input.current?.focus();
        });
      }}
      onKeyDown={event => { if (event.key === "Escape") onClose(); }}
    >
      <input
        ref={input}
        value={text}
        onChange={event => setText(event.target.value)}
        maxLength={200}
        aria-label={label}
        placeholder={placeholder}
        className="min-h-11 min-w-0 flex-1 basis-full rounded-xl lg:basis-48 border border-border bg-background px-3 text-base text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary sm:text-sm"
      />
      {lists && lists.length > 1 && setListId && (
        <select
          value={listId}
          onChange={event => setListId(event.target.value)}
          aria-label="Which list"
          className="min-h-11 min-w-0 flex-1 rounded-xl border border-border bg-background px-2 text-base lg:max-w-[12rem] lg:flex-none lg:text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
        >
          {lists.map(list => <option key={list.id} value={list.id}>{list.name}</option>)}
        </select>
      )}
      <button type="submit" disabled={busy || !text.trim()} className="ml-auto min-h-11 rounded-xl lg:ml-0 bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
        {busy ? "Adding…" : "Add"}
      </button>
      <CloseButton onClose={onClose} />
      {error && <p className="w-full px-1 text-sm text-destructive" role="alert">{error}</p>}
    </form>
  );
}

function GroceryForm({ onClose, onDone }: FormProps) {
  const queryClient = useQueryClient();
  const { data: lists, isLoading } = useGetGroceryLists({ query: { queryKey: getGetGroceryListsQueryKey() } });
  const { data: properties } = useGetProperties({ query: { queryKey: getGetPropertiesQueryKey() } });
  const add = useAddGroceryItem();
  const [picked, setPicked] = useState("");
  const [error, setError] = useState("");
  if (isLoading) return null;
  if (!lists?.length) {
    return (
      <EmptyLine onClose={onClose}>
        No shopping list yet. <Link href="/meals?view=shopping" className="font-semibold text-primary hover:underline">Start one in Kitchen</Link>
      </EmptyLine>
    );
  }
  // The same list Kitchen → Shopping opens on, so a quick add is found there.
  const home = mainHome(properties);
  const list = mainShoppingList(lists, home?.id, picked) ?? lists[0];
  const named = lists.map(item => ({ id: item.id, name: shoppingListLabel(item, lists) }));
  return (
    <QuickForm
      label="Grocery item"
      placeholder="Milk, eggs, bananas…"
      busy={add.isPending}
      error={error}
      lists={named}
      listId={list.id}
      setListId={setPicked}
      onClose={onClose}
      onSubmit={async name => {
        setError("");
        try {
          // No store: the server picks the remembered one (lib/groceryStoreMemory.ts).
          await add.mutateAsync({ id: list.id, data: { name } });
          void queryClient.invalidateQueries({ queryKey: getGetGroceryItemsQueryKey(list.id) });
          void queryClient.invalidateQueries({ queryKey: getGetGroceryListsQueryKey() });
          onDone({ text: `Added “${name}” to ${list.name}.`, href: `/meals?view=shopping&list=${encodeURIComponent(list.id)}` });
          return true;
        } catch {
          setError("Couldn’t add that. Try again.");
          return false;
        }
      }}
    />
  );
}

function TodoForm({ onClose, onDone }: FormProps) {
  const queryClient = useQueryClient();
  const { data: lists, isLoading } = useGetTodoLists({ query: { queryKey: getGetTodoListsQueryKey() } });
  const add = useAddTodoItem();
  const [picked, setPicked] = useState("");
  const [error, setError] = useState("");
  if (isLoading) return null;
  if (!lists?.length) return <EmptyLine onClose={onClose}>No to-do lists yet. Use “New list” to start one.</EmptyLine>;
  // An ordinary list first: House projects are bigger than a quick to-do.
  const fallback = lists.find(list => list.kind !== "house_projects") ?? lists[0];
  const list = lists.find(item => item.id === picked) ?? fallback;
  return (
    <QuickForm
      label="To-do"
      placeholder="Call the plumber…"
      busy={add.isPending}
      error={error}
      lists={lists}
      listId={list.id}
      setListId={setPicked}
      onClose={onClose}
      onSubmit={async content => {
        setError("");
        try {
          await add.mutateAsync({ id: list.id, data: { content } });
          void queryClient.invalidateQueries({ queryKey: getGetTodoItemsQueryKey(list.id) });
          void queryClient.invalidateQueries({ queryKey: getGetTodoListsQueryKey() });
          onDone({ text: `Added “${content}” to ${list.name}.`, href: "/tasks?view=todos" });
          return true;
        } catch {
          setError("Couldn’t add that. Try again.");
          return false;
        }
      }}
    />
  );
}

function NewListForm({ onClose, onDone }: FormProps) {
  const queryClient = useQueryClient();
  const create = useCreateTodoList();
  const [error, setError] = useState("");
  return (
    <QuickForm
      label="New list name"
      placeholder="Packing for the cabin…"
      busy={create.isPending}
      error={error}
      onClose={onClose}
      onSubmit={async name => {
        setError("");
        try {
          await create.mutateAsync({ data: { name } });
          void queryClient.invalidateQueries({ queryKey: getGetTodoListsQueryKey() });
          onDone({ text: `Made the list “${name}”.`, href: "/tasks?view=todos" });
          return true;
        } catch {
          setError("Couldn’t make that list. Try again.");
          return false;
        }
      }}
    />
  );
}
