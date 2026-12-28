import { tidyText } from "./showWords.ts";

/**
 * The name this screen is listening for, while it listens (KioskWake.tsx sets
 * it from its own settings), so a show played over the speakers can leave out
 * lines that would wake it. Null: not listening, or not known yet; Homie and
 * its sound-alikes are never said either way (lib/showWords.ts). Memory only.
 */
let current: string | null = null;
const listeners = new Set<() => void>();
export function setListenedName(name: string | null): void {
  if (name === current) return;
  current = name;
  listeners.forEach(listener => listener());
}
export const listenedName = (): string | null => current;
export function onListenedName(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const words = (text: string) => tidyText(text).normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const GREETING = new Set(["hey", "hi", "hello", "ok", "okay", "yo"]);

/**
 * Whether `text` has the wake name in it. A greeting in front doesn't count
 * ("Hey Jarvis" is heard in "Jarvis"); a plural or "'s" does ("Computers"),
 * and a longer name only when said whole.
 */
export function saysName(text: string, name: string | null): boolean {
  const all = words(name ?? "");
  const rest = all.filter(word => !GREETING.has(word));
  const wanted = rest.length ? rest : all;
  if (wanted.length === 0) return false;
  const said = words(text);
  return said.some((_, i) => wanted.every((word, k) => said[i + k] === word || (k === wanted.length - 1 && said[i + k] === `${word}s`)));
}
