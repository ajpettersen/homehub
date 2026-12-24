import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { X } from "lucide-react";

// Settings → Wall screen → Screens → "Preview gym screen": the gym screen drawn at a tablet's size inside the
// signed-in app. The screen itself is in a frame (pages/GymPreviewFrame.tsx) the tablet's size, so its layout
// reads the tablet's width and height, scaled down to fit this window. It is the screen's own code with
// the app's data; nothing in the preview reaches a real screen, the Spotify account or a speaker.

type View = "open" | "locked" | "rest";
type Size = "11" | "8";
type Time = "day" | "night";

/** CSS pixels in landscape: an 11" tablet (1280×800) and the Lenovo Tab M8 (1280×800 at 1.33×, 962×601). */
const SIZES: Record<Size, { width: number; height: number; label: string }> = {
  "11": { width: 1280, height: 800, label: "11 inch" },
  "8": { width: 962, height: 601, label: "8 inch" },
};
const VIEWS: Array<[View, string]> = [["open", "Open"], ["locked", "Locked"], ["rest", "Resting"]];
const TIMES: Array<[Time, string]> = [["day", "Day"], ["night", "Night"]];
const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

function Choice<T extends string>({ label, value, options, onPick }: { label: string; value: T; options: Array<[T, string]>; onPick: (value: T) => void }) {
  return (
    <div className="flex rounded-xl bg-white/10 p-1" role="radiogroup" aria-label={label}>
      {options.map(([id, text]) => (
        <button key={id} type="button" role="radio" aria-checked={value === id} onClick={() => onPick(id)}
          className={`h-11 rounded-lg px-3 text-sm font-semibold md:h-9 ${value === id ? "bg-white text-neutral-900" : "text-white/85 hover:bg-white/10"}`}>
          {text}
        </button>
      ))}
    </div>
  );
}

export default function GymPreview() {
  const search = useSearch();
  const [, navigate] = useLocation();
  const screen = new URLSearchParams(search).get("screen");
  const [view, setView] = useState<View>("open");
  const [size, setSize] = useState<Size>("11");
  const [time, setTime] = useState<Time>(() => {
    const hour = new Date().getHours();
    return hour < 7 || hour >= 19 ? "night" : "day";
  });
  const stage = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = stage.current;
    if (!element) return;
    const measure = () => setRoom({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // The app's page title while it's open.
  useEffect(() => {
    const before = document.title;
    document.title = "Gym screen preview · HomeHub";
    return () => { document.title = before; };
  }, []);

  const device = SIZES[size];
  // Never bigger than the tablet's own pixels; smaller to fit this window, with a little room around it.
  const scale = room.width && room.height ? Math.min(1, (room.width - 32) / device.width, (room.height - 32) / device.height) : 0;
  const params = new URLSearchParams({ view, time, ...(screen ? { screen } : {}) });
  const close = () => navigate("/settings/wall-screen#screens");

  return (
    <div className="flex h-[100dvh] flex-col bg-neutral-900 text-white">
      <header className="flex flex-wrap items-center gap-3 px-4 py-3">
        <span className="rounded-full bg-amber-300 px-3 py-1 text-xs font-bold uppercase tracking-wide text-neutral-900">Preview</span>
        <h1 className="mr-auto text-base font-semibold">Gym screen</h1>
        {/* One group, so a narrow window moves the choices and Close down together. */}
        <div className="flex flex-wrap items-center gap-3">
          <Choice<View> label="What it shows" value={view} options={VIEWS} onPick={setView} />
          <Choice<Size> label="Tablet size" value={size} options={(Object.keys(SIZES) as Size[]).map(id => [id, SIZES[id].label])} onPick={setSize} />
          <Choice<Time> label="Day or night" value={time} options={TIMES} onPick={setTime} />
          <button type="button" onClick={close} className="flex h-12 items-center gap-1.5 rounded-xl bg-white px-4 text-sm font-semibold text-neutral-900 md:h-10">
            <X className="h-4 w-4" /> Close
          </button>
        </div>
      </header>
      <p className="px-4 pb-2 text-xs text-white/70">
        Today's workouts and your wall screen's look. Nothing here reaches the gym screen: any four digits open it, and the music is a sample.
      </p>
      <div ref={stage} className="relative min-h-0 flex-1 overflow-hidden">
        {scale > 0 && (
          <div className="absolute left-1/2 top-1/2 overflow-hidden rounded-[18px] shadow-2xl ring-8 ring-black"
            style={{ width: device.width, height: device.height, transform: `translate(-50%, -50%) scale(${scale})` }}>
            <iframe
              // A new frame for each choice: the screen starts fresh, as a tablet would.
              key={params.toString()}
              title="Gym screen preview"
              src={`${BASE}/gym-preview/frame?${params.toString()}`}
              width={device.width}
              height={device.height}
              className="block border-0 bg-black"
            />
          </div>
        )}
      </div>
    </div>
  );
}
