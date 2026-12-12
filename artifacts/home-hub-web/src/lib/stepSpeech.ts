import { useCallback, useEffect, useState } from "react";

/**
 * Reading recipe steps aloud with the browser's own voice (speechSynthesis):
 * free, no server, nothing sent anywhere. The wall screen goes through
 * lib/kioskAudio.ts instead so its microphone knows the screen is talking.
 */
export function canSpeak(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

export function speakStep(text: string, onEnd?: () => void): void {
  if (!canSpeak()) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.rate = 0.95;
  utterance.lang = navigator.language || "en-US";
  utterance.onend = utterance.onerror = () => onEnd?.();
  window.speechSynthesis.speak(utterance);
}

export function stopStepSpeech(): void {
  if (canSpeak()) window.speechSynthesis.cancel();
}

/** A remembered on/off switch (e.g. "Read each step"), per browser. */
export function useStoredSwitch(key: string, initial = false): [boolean, (value: boolean) => void] {
  const [value, setValue] = useState(() => {
    try {
      const stored = localStorage.getItem(key);
      return stored === null ? initial : stored === "1";
    } catch {
      return initial;
    }
  });
  const set = useCallback((next: boolean) => {
    setValue(next);
    try { localStorage.setItem(key, next ? "1" : "0"); } catch { /* private mode */ }
  }, [key]);
  return [value, set];
}

/** Stops any reading when the component goes away. */
export function useStopSpeechOnUnmount(stop: () => void = stopStepSpeech): void {
  useEffect(() => stop, [stop]);
}
