import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ShowReplayView } from "@/components/shows/ShowReplayView";
import type { ShowReplay } from "@/lib/showReplay";
import "./watch.css";

// One shared show, for whoever has its link (watch.html, api-server
// lib/watchPage.ts and routes/sharedShow.ts). A page of its own: no sign-in,
// no app, nothing else about the family, and nothing kept in the browser. The
// token is the part of the address after #, which browsers send nowhere; it
// goes in the body of two requests and nowhere else.

async function ask(path: string, token: string): Promise<Response> {
  const response = await fetch(`${import.meta.env.BASE_URL}api/shared-show${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }), cache: "no-store", credentials: "omit",
  });
  if (!response.ok) throw new Error(response.status === 429 ? "busy" : response.status === 404 ? "gone" : "failed");
  return response;
}

function Watch() {
  const [found, setFound] = useState<{ show: ShowReplay; sound: ArrayBuffer } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    const token = window.location.hash.slice(1);
    Promise.all([ask("", token).then(response => response.json() as Promise<ShowReplay>), ask("/sound", token).then(response => response.arrayBuffer())])
      .then(([show, sound]) => setFound({ show, sound }), (err: Error) => setProblem(err.message));
    // A different link opened in the same tab.
    const again = () => window.location.reload();
    window.addEventListener("hashchange", again);
    return () => window.removeEventListener("hashchange", again);
  }, []);
  if (found) return <ShowReplayView show={found.show} sound={found.sound} />;
  return (
    <main className="flex min-h-[100dvh] items-center justify-center bg-[#0f1a33] px-6 text-center text-white">
      {problem
        ? <p role="alert" className="max-w-sm text-lg font-semibold">{problem === "gone" ? "This link doesn't work any more. Ask the person who sent it for a new one." : problem === "busy" ? "Too many people are watching. Try again in a minute." : "This didn't load. Check the connection and try again."}</p>
        : <p role="status" className="text-lg font-semibold">Getting the show…</p>}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Watch />);
