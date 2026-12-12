import { useRef, useState, type ReactNode } from "react";
import { Trash2 } from "lucide-react";

const REVEAL = 96;

/**
 * Swipe a row left to show a red Delete button behind it; tapping Delete is
 * what deletes, so a stray swipe never does. Vertical scrolling is left to
 * the browser (touch-action: pan-y). Tapping the row while it's open closes it.
 */
export function SwipeToDelete({ children, onDelete, label, className = "" }: {
  children: ReactNode;
  onDelete: () => void;
  label: string;
  className?: string;
}) {
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const start = useRef<{ x: number; y: number; base: number; horizontal: boolean | null } | null>(null);
  const moved = useRef(false);
  const open = offset <= -REVEAL / 2;

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse") return; // a mouse uses the card's menu
    start.current = { x: e.clientX, y: e.clientY, base: offset, horizontal: null };
    moved.current = false;
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const s = start.current;
    if (!s) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (s.horizontal === null) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      s.horizontal = Math.abs(dx) > Math.abs(dy);
      if (!s.horizontal) { start.current = null; return; }
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      setDragging(true);
    }
    moved.current = true;
    setOffset(Math.max(-REVEAL - 24, Math.min(0, s.base + dx)));
  };
  const onPointerEnd = () => {
    const s = start.current;
    start.current = null;
    setDragging(false);
    if (!s || !s.horizontal) return;
    setOffset(prev => (prev <= -REVEAL / 2 ? -REVEAL : 0));
  };

  return (
    <div className={`relative overflow-hidden rounded-2xl ${className}`}>
      <button
        type="button"
        onClick={() => { setOffset(0); onDelete(); }}
        tabIndex={open ? 0 : -1}
        aria-hidden={!open}
        aria-label={`Delete ${label}`}
        className="absolute inset-y-0 right-0 flex items-center justify-center gap-1.5 bg-destructive text-sm font-bold text-destructive-foreground"
        style={{ width: REVEAL }}
        data-testid="swipe-delete"
      >
        <Trash2 className="h-4 w-4" /> Delete
      </button>
      <div
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onClickCapture={e => {
          // A swipe (or a tap that closes an open row) isn't a click on the card.
          if (moved.current || open) { e.preventDefault(); e.stopPropagation(); moved.current = false; setOffset(0); }
        }}
        className="relative h-full touch-pan-y"
        style={{ transform: `translateX(${offset}px)`, transition: dragging ? "none" : "transform 180ms ease-out" }}
      >
        {children}
      </div>
    </div>
  );
}
