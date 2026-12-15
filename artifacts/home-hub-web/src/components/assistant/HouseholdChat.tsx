import React, { useState, useRef, useEffect, useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetDashboardQueryKey,
  useListAiMemories, getListAiMemoriesQueryKey, useDeleteAiMemory,
  getGetChoresQueryKey, getGetMealPlansQueryKey, getGetGroceryListsQueryKey,
  getGetMaintenanceTasksQueryKey,
} from "@workspace/api-client-react";
import {
  AlertTriangle, Sparkles, Send, Paperclip, X, Loader2, Brain, ChevronDown, ChevronUp, MessageSquare,
} from "lucide-react";

import { Link } from "wouter";
import { getResolvedTimeZone } from "@/lib/dateOnly";

/** Why the conversation couldn't load: the server's 403 says when it's setup, not the network. */
type HistoryProblem = false | "network" | "no_home" | "no_access";

async function historyProblemFrom(res: Response): Promise<HistoryProblem> {
  if (res.status !== 403) return "network";
  const body = await res.json().catch(() => null);
  return body?.code === "no_home" ? "no_home" : "no_access";
}

// The HomeHub Assistant: a panel from the button in the corner of every page on a computer
// (AssistantDock.tsx, mounted once in Shell so the conversation outlives closing it), and its own
// page on phones (pages/Assistant.tsx).

function memorySourceLabel(source?: string | null): string | null {
  if (source === "meals") return "from meal ratings";
  if (source === "chat") return "from chat";
  if (source === "auto") return "automatically learned";
  return null;
}

// ── AI Chat ──────────────────────────────────────────────────────────────────

type Role = "user" | "assistant";
interface Message { role: Role; content: string; images?: string[]; memorized?: string[]; }

const EXAMPLE_PROMPT = "What should we have for dinner tonight?";

function ChatBubble({ msg }: { msg: Message }) {
  const isUser = msg.role === "user";
  return (
    <div className={`flex gap-2.5 ${isUser ? "justify-end" : "justify-start"}`}>
      {!isUser && (
        <div className="w-7 h-7 rounded-full bg-primary/10 flex items-center justify-center shrink-0 mt-0.5">
          <Sparkles className="w-3.5 h-3.5 text-primary" />
        </div>
      )}
      <div className={`min-w-0 max-w-[90%] sm:max-w-[80%] space-y-1.5 ${isUser ? "items-end" : "items-start"} flex flex-col`}>
        {msg.images?.map((src, i) => (
          <img key={i} src={src} alt="attached" className="rounded-xl max-h-40 object-cover border border-border" />
        ))}
        <div className={`max-w-full px-4 py-2.5 rounded-2xl text-sm leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere] ${
          isUser
            ? "bg-primary text-primary-foreground rounded-tr-sm"
            : "bg-card border border-border text-foreground rounded-tl-sm shadow-sm"
        }`}>
          {msg.content}
        </div>
        {msg.memorized && msg.memorized.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mt-0.5">
            {msg.memorized.map((fact, i) => (
              <span key={i} className="inline-flex items-center gap-1 px-2 py-0.5 bg-primary/8 border border-primary/20 text-primary text-[10px] font-semibold rounded-full">
                <Brain className="w-3 h-3" /> Remembered: {fact}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function ThinkingBubble() {
  return (
    <div className="flex gap-2.5 justify-start">
      <div className="w-7 h-7 rounded-full bg-primary/10 flex items-center justify-center shrink-0 mt-0.5">
        <Sparkles className="w-3.5 h-3.5 text-primary" />
      </div>
      <div className="px-4 py-3 rounded-2xl rounded-tl-sm bg-card border border-border shadow-sm flex items-center gap-1.5">
        {[0, 1, 2].map(i => (
          <span key={i} className="w-1.5 h-1.5 bg-primary/40 rounded-full animate-bounce"
            style={{ animationDelay: `${i * 150}ms` }} />
        ))}
      </div>
    </div>
  );
}

// Collapsed, the assistant is a single ask bar so past conversations don't
// crowd the overview; sending a message (or tapping "Continue") opens it.
export function HouseholdChat({ defaultExpanded, page = false, headerActions, focusInput = false }: {
  defaultExpanded: boolean;
  /** Its own page or panel: always open, as tall as its box, the conversation scrolling above the box you type in. */
  page?: boolean;
  /** Extra buttons at the end of the header (the panel's Expand and Close). */
  headerActions?: React.ReactNode;
  /** When this turns true (the panel opens), the box you type in gets the focus. */
  focusInput?: boolean;
}) {
  const queryClient = useQueryClient();
  const [expandedState, setExpanded] = useState(defaultExpanded || page);
  const expanded = page || expandedState;
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [chatError, setChatError] = useState(false);
  const [lastFailedMsg, setLastFailedMsg] = useState<Message | null>(null);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<HistoryProblem>(false);
  // Setup problems (no home, account not approved) won't fix themselves with a retry.
  const blocked = historyError === "no_home" || historyError === "no_access";
  const [clearingHistory, setClearingHistory] = useState(false);
  const [clearHistoryError, setClearHistoryError] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [deleteMemoryErrorId, setDeleteMemoryErrorId] = useState<number | null>(null);

  const {
    data: memoriesData,
    isError: isMemoriesError,
    isFetching: isMemoriesLoading,
    refetch: loadMemories
  } = useListAiMemories({
    query: { queryKey: getListAiMemoriesQueryKey(), retry: false }
  });
  const memories = memoriesData?.memories ?? [];
  const deleteMemoryMutation = useDeleteAiMemory();

  const fileRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const messagesScrollRef = useRef<HTMLDivElement>(null);

  // The box is disabled while history loads and while a reply is coming, so
  // this runs again once it's usable.
  useEffect(() => {
    if (focusInput && !historyLoading && !loading) textareaRef.current?.focus();
  }, [focusInput, historyLoading, loading]);

  // Keep the newest message in view. Without this, new replies can land
  // below the fold of the chat's own small scroll region and the person
  // has to go hunt for them — especially disorienting on a phone screen.
  useEffect(() => {
    const el = messagesScrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [messages, loading, expanded]);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    setHistoryError(false);
    try {
      const res = await fetch("/api/ai/chat/history", { credentials: "include" });
      if (!res.ok) {
        setHistoryError(await historyProblemFrom(res));
        return;
      }
      const data = await res.json();
      const restored: Message[] = Array.isArray(data.messages)
        ? data.messages
          .filter((message: any) =>
            (message?.role === "user" || message?.role === "assistant") &&
            typeof message?.content === "string",
          )
          .map((message: any) => ({
            role: message.role,
            content: message.content,
            images: Array.isArray(message.images)
              ? message.images.filter((image: unknown) =>
                  typeof image === "string" &&
                  image.startsWith("/api/ai/chat/attachments/"),
                )
              : undefined,
          }))
        : [];
      setMessages(restored);
    } catch {
      setHistoryError("network");
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const handleDeleteMemory = (id: number) => {
    setDeleteMemoryErrorId(null);
    deleteMemoryMutation.mutate({ id: String(id) }, {
      onSuccess: () => { queryClient.invalidateQueries({ queryKey: getListAiMemoriesQueryKey() }); },
      onError: () => { setDeleteMemoryErrorId(id); }
    });
  };

  const clearHistory = async () => {
    setClearingHistory(true);
    setClearHistoryError(false);
    try {
      const res = await fetch("/api/ai/chat/history", {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) throw new Error("Failed to clear chat history");
      setMessages([]);
    } catch {
      setClearHistoryError(true);
    } finally {
      setClearingHistory(false);
    }
  };

  const readFileAsDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

  const handleFiles = async (files: FileList | null) => {
    if (!files) return;
    const dataUrls = await Promise.all(Array.from(files).slice(0, 3).map(readFileAsDataUrl));
    setImages(prev => [...prev, ...dataUrls].slice(0, 3));
  };

  const send = async (text = input, overrideImages?: string[]) => {
    const imagesToUse = overrideImages ?? images;
    if (historyLoading || loading || (!text.trim() && imagesToUse.length === 0)) return;
    const userMsg: Message = { role: "user", content: text.trim(), images: imagesToUse.length > 0 ? [...imagesToUse] : undefined };
    const newMessages = [...messages, userMsg];
    setMessages(newMessages);
    setExpanded(true);
    setInput("");
    if (textareaRef.current) {
      textareaRef.current.style.height = "44px";
    }
    setImages([]);
    setLoading(true);

    setChatError(false);
    setLastFailedMsg(null);
    try {
      const profileResponse = await fetch("/api/me", { credentials: "include" });
      if (!profileResponse.ok) {
        const profileData = await profileResponse.json();
        throw new Error(profileData.error ?? "Sign in to use the household assistant");
      }
      const res = await fetch(`/api/ai/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: newMessages.map(m => ({ role: m.role, content: m.content })),
          images: userMsg.images,
          timezone: getResolvedTimeZone(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed");
      setMessages(prev => [
        ...prev,
        { role: "assistant", content: data.reply, memorized: data.memorized ?? [] },
      ]);
      if (data.memorized?.length > 0) void loadMemories();

      const changedDomains = new Set(
        Array.isArray(data.changedDomains)
          ? data.changedDomains.filter((domain: unknown) =>
              domain === "meals" ||
              domain === "groceries" ||
              domain === "maintenance" ||
              domain === "chores",
            )
          : [],
      );
      if (changedDomains.size > 0) {
        const queryRoots = {
          dashboard: String(getGetDashboardQueryKey()[0]),
          meals: String(getGetMealPlansQueryKey()[0]),
          groceries: String(getGetGroceryListsQueryKey()[0]),
          maintenance: String(getGetMaintenanceTasksQueryKey()[0]),
          chores: String(getGetChoresQueryKey()[0]),
        };
        void queryClient.invalidateQueries({
          predicate: (query) => {
            const root = String(query.queryKey[0] ?? "");
            if (root === queryRoots.dashboard) return true;
            if (changedDomains.has("meals") && root.startsWith(queryRoots.meals)) return true;
            if (changedDomains.has("groceries") && root.startsWith(queryRoots.groceries)) return true;
            if (changedDomains.has("maintenance") && root.startsWith(queryRoots.maintenance)) return true;
            return changedDomains.has("chores") && root.startsWith(queryRoots.chores);
          },
        });
      }
    } catch (err: any) {
      setMessages(prev => prev.slice(0, -1)); // Remove the user message from history
      setLastFailedMsg(userMsg);
      setChatError(true);
    } finally {
      setLoading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
  };

  const autoResize = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.max(44, Math.min(el.scrollHeight, 120)) + "px";
  };

  const isEmpty = !historyLoading && !historyError && messages.length === 0;
  const showConversation = expanded || historyError;

  return (
    <div className={`rounded-2xl border border-border bg-card shadow-sm overflow-hidden ${page ? "flex h-full min-h-0 flex-col" : ""}`}>
      {expanded ? (
        <div className="flex flex-wrap items-center gap-x-2 pl-5 pr-2 border-b border-border">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Sparkles className="w-4 h-4 text-primary" /> HomeHub Assistant
          </h2>
          <div className="ml-auto flex items-center">
            {clearHistoryError && (
              <div className="flex items-center gap-1.5 text-[11px] text-destructive font-medium mr-1" role="alert">
                <AlertTriangle className="w-3 h-3" /> Could not clear.
                <button onClick={clearHistory} disabled={clearingHistory} className="underline underline-offset-2 p-1">Retry</button>
              </div>
            )}
            <button
              onClick={() => setMemoryOpen(v => !v)}
              aria-expanded={memoryOpen}
              className={`flex items-center gap-1.5 px-3 min-h-[44px] rounded-xl text-xs font-semibold transition-colors ${
                memoryOpen ? "bg-primary/10 text-primary" : "text-muted-foreground hover:text-primary hover:bg-primary/5"
              }`}
              title="View what the assistant remembers"
            >
              <Brain className="w-4 h-4" />
              {memories.length > 0 ? `${memories.length} memories` : "Memories"}
            </button>
            {messages.length > 0 && (
              <button
                onClick={clearHistory}
                disabled={clearingHistory || loading}
                className="text-xs font-semibold text-muted-foreground hover:text-foreground transition-colors px-3 min-h-[44px] rounded-xl hover:bg-muted disabled:opacity-40"
              >
                {clearingHistory ? "Clearing…" : "Clear"}
              </button>
            )}
            {!page && <button
              onClick={() => { setExpanded(false); setMemoryOpen(false); }}
              className="flex items-center gap-1 text-xs font-semibold text-muted-foreground hover:text-foreground transition-colors px-3 min-h-[44px] rounded-xl hover:bg-muted"
            >
              <ChevronUp className="w-4 h-4" /> Hide
            </button>}
            {headerActions}
          </div>
        </div>
      ) : messages.length > 0 && (
        <button
          onClick={() => setExpanded(true)}
          className="flex w-full items-center gap-2 px-5 min-h-[44px] border-b border-border text-xs font-semibold text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors"
        >
          <MessageSquare className="w-4 h-4" />
          Continue your conversation
          <span className="font-normal">· {messages.length} message{messages.length === 1 ? "" : "s"}</span>
          <ChevronDown className="w-4 h-4 ml-auto" />
        </button>
      )}

      {/* Memory panel */}
      {expanded && memoryOpen && (
        <div className="border-b border-border bg-primary/3 px-5 py-3">
          <p className="text-[11px] font-semibold text-primary/70 uppercase tracking-wider mb-2">
            What I know about your family
          </p>
          {isMemoriesError ? (
            <div className="flex items-center gap-2 text-xs text-destructive">
              <AlertTriangle className="w-3 h-3" />
              <span>Failed to load memories.</span>
              <button
                onClick={() => {
                  queryClient.resetQueries({ queryKey: getListAiMemoriesQueryKey() });
                  void loadMemories();
                }}
                disabled={isMemoriesLoading}
                className="underline font-semibold ml-1 disabled:opacity-50"
              >
                {isMemoriesLoading ? "Retrying..." : "Retry"}
              </button>
            </div>
          ) : isMemoriesLoading ? (
            <p className="text-xs text-muted-foreground py-1">Loading memories…</p>
          ) : memories.length === 0 ? (
            <p className="text-xs text-muted-foreground py-1">
              Nothing stored yet. Tell me your preferences and I'll remember them for next time.
            </p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {memories.map(m => {
                const isError = deleteMemoryErrorId === m.id;
                const isDeleting = deleteMemoryMutation.isPending && deleteMemoryMutation.variables?.id === String(m.id);
                return (
                  <div key={m.id} className="group flex flex-col gap-1">
                    <div className="flex items-start gap-2">
                      <Brain className="w-3 h-3 text-primary/50 mt-0.5 shrink-0" />
                      <div className="flex-1 min-w-0">
                        <p className="text-xs text-foreground leading-snug">{m.content}</p>
                        {memorySourceLabel(m.source) && (
                          <p className="text-[10px] text-muted-foreground mt-0.5">{memorySourceLabel(m.source)}</p>
                        )}
                      </div>
                      <button
                        onClick={() => handleDeleteMemory(Number(m.id))}
                        disabled={isDeleting}
                        className="w-11 h-11 flex items-center justify-center text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-lg opacity-100 lg:opacity-0 group-hover:opacity-100 transition-all disabled:opacity-30 shrink-0 ml-1"
                        title="Forget this"
                      >
                        {isDeleting ? <Loader2 className="w-4 h-4 animate-spin" /> : <X className="w-4 h-4" />}
                      </button>
                    </div>
                    {isError && (
                      <div className="flex items-center gap-1.5 text-[11px] text-destructive font-medium pl-5" role="alert">
                        <AlertTriangle className="w-3 h-3" /> Could not forget memory.
                        <button onClick={() => handleDeleteMemory(Number(m.id))} disabled={isDeleting} className="underline underline-offset-2 ml-1 p-1 disabled:opacity-50">Retry</button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Messages */}
      {showConversation && <div
        ref={messagesScrollRef}
        className={`overflow-y-auto overscroll-contain px-5 transition-all ${page ? "min-h-0 flex-1 py-4" : isEmpty && !historyError ? "h-0" : "max-h-[480px] py-4"}`}
      >
        <div className="space-y-4">
          {historyLoading && <p className="text-xs text-muted-foreground text-center py-2">Loading conversation…</p>}
          {historyError === "no_home" && (
            <div className="flex flex-col items-center justify-center py-6 text-center">
              <p className="text-sm font-semibold text-foreground">Add your home first</p>
              <p className="text-xs text-muted-foreground mt-1 mb-3">The assistant works with your home's meals, chores and lists, so it needs a home to start.</p>
              <Link
                href="/tasks?view=maintenance#properties"
                className="inline-flex items-center bg-primary text-primary-foreground px-4 py-2 min-h-[44px] rounded-xl font-bold text-xs hover:opacity-90 transition-colors"
              >
                Add your home
              </Link>
            </div>
          )}
          {historyError === "no_access" && (
            <div className="flex flex-col items-center justify-center py-6 text-center">
              <p className="text-sm font-semibold text-foreground">Your account isn't set up for the assistant yet</p>
              <p className="text-xs text-muted-foreground mt-1">A household admin needs to approve your account first.</p>
            </div>
          )}
          {historyError === "network" && (
            <div className="flex flex-col items-center justify-center py-6 text-center">
              <AlertTriangle className="w-8 h-8 text-muted-foreground mb-3" />
              <p className="text-sm font-semibold text-foreground">Couldn't load chat history</p>
              <p className="text-xs text-muted-foreground mt-1 mb-3">Check your connection and try again.</p>
              <button
                onClick={() => void loadHistory()}
                disabled={historyLoading}
                className="bg-secondary text-secondary-foreground border border-secondary px-4 py-2 min-h-[44px] rounded-xl font-bold text-xs hover:opacity-90 transition-colors disabled:opacity-50"
              >
                Retry
              </button>
            </div>
          )}
          {messages.map((m, i) => <ChatBubble key={i} msg={m} />)}
          {loading && <ThinkingBubble />}
          {chatError && lastFailedMsg && (
            <div className="flex flex-col gap-2 p-3 bg-destructive/10 border border-destructive/20 rounded-xl mt-2 text-sm text-destructive" role="alert">
              <p className="font-semibold flex items-center gap-1.5"><AlertTriangle className="w-4 h-4" /> Something went wrong</p>
              <p>The assistant could not process your message.</p>
              <div className="flex gap-2 mt-1">
                <button
                  onClick={() => {
                    setInput(lastFailedMsg.content);
                    setImages(lastFailedMsg.images ?? []);
                    setChatError(false);
                    setLastFailedMsg(null);
                    setTimeout(autoResize, 0);
                  }}
                  className="bg-destructive text-destructive-foreground px-4 py-2 min-h-[44px] rounded-xl font-bold text-sm hover:bg-destructive/90 transition-colors"
                >
                  Restore message
                </button>
              </div>
            </div>
          )}
        </div>
      </div>}

      {/* Empty state hint */}
      {expanded && isEmpty && (
        <div className="px-5 pb-3 pt-1">
          <p className="text-xs text-muted-foreground">
            Ask anything —{" "}
            <button
              onClick={() => send(EXAMPLE_PROMPT)}
              className="text-primary/70 hover:text-primary underline underline-offset-2 transition-colors"
            >
              "{EXAMPLE_PROMPT}"
            </button>
          </p>
        </div>
      )}

      {/* Image previews */}
      {images.length > 0 && (
        <div className="px-5 pt-3 flex gap-2 flex-wrap">
          {images.map((src, i) => (
            <div key={i} className="relative group">
              <img src={src} alt="preview" className="w-16 h-16 rounded-xl object-cover border border-border" />
              <button
                onClick={() => setImages(imgs => imgs.filter((_, j) => j !== i))}
                aria-label="Remove photo"
                className="absolute -top-1 -right-1 w-5 h-5 bg-destructive text-white rounded-full flex items-center justify-center opacity-100 lg:opacity-0 lg:group-hover:opacity-100 transition-opacity">
                <X className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Input bar */}
      <div className={`px-4 py-3 flex items-end gap-2 bg-card ${showConversation ? "border-t border-border" : ""}`}>
        {!expanded && <Sparkles className="w-4 h-4 text-primary shrink-0 self-center" aria-hidden="true" />}
        <button
          onClick={() => fileRef.current?.click()}
          className="w-11 h-11 flex items-center justify-center rounded-xl text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors shrink-0"
          title="Attach photo"
        >
          <Paperclip className="w-5 h-5" />
        </button>
        <input ref={fileRef} type="file" accept="image/*" multiple className="hidden"
          onChange={e => handleFiles(e.target.files)} />

        <textarea
          ref={textareaRef}
          value={input}
          onChange={e => { setInput(e.target.value); autoResize(); }}
          onKeyDown={handleKeyDown}
          disabled={historyLoading || loading || blocked}
          placeholder={expanded ? "Ask anything… or attach a photo" : "Ask HomeHub anything…"}
          aria-label="Ask the HomeHub Assistant"
          rows={1}
          className="min-w-0 flex-1 bg-muted/50 border border-border rounded-xl px-3 py-2.5 text-base placeholder:text-sm placeholder:whitespace-nowrap sm:placeholder:text-base resize-none focus:outline-none focus:border-primary transition-colors min-h-[44px] max-h-[120px]"
          style={{ height: "44px" }}
        />

        <button
          onClick={() => send()}
          disabled={historyLoading || loading || blocked || (!input.trim() && images.length === 0)}
          className="w-11 h-11 flex items-center justify-center rounded-xl bg-primary text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-40 shrink-0"
        >
          {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : <Send className="w-5 h-5" />}
        </button>
      </div>
    </div>
  );
}

