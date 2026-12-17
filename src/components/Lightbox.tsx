import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, ExternalLink, X } from "lucide-react";
import { t } from "../lib/i18n";

/** A photo or video to show full screen. */
export interface ViewerItem {
  /** The address to show: the largest copy worth loading. */
  src: string;
  type: "image" | "video";
  alt?: string;
  /** For pictures linked from another site: the address they were linked by, to open there. */
  link?: string;
}

const MAX_ZOOM = 4;

type Gesture =
  | { kind: "none" }
  | { kind: "swipe"; x: number; y: number }
  | { kind: "pan"; x: number; y: number; tx: number; ty: number }
  | { kind: "pinch"; dist: number; scale: number };

/**
 * Photos and videos full screen, in the page itself: in the phone apps a tap
 * on a photo used to open it in the browser. Swipe or use the arrows to go
 * through the rest, pinch or double tap to zoom, swipe down or press back
 * (Android, or the browser's) to close. `aside` shows beside or under the
 * photo, for an album photo's caption and comments.
 */
export default function Lightbox({ items, index, onIndex, onClose, aside }: {
  items: ViewerItem[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  aside?: ReactNode;
}) {
  const item = items[index];
  const many = items.length > 1;
  const [zoom, setZoom] = useState({ scale: 1, x: 0, y: 0 });
  const [drag, setDrag] = useState({ x: 0, y: 0 });
  const gesture = useRef<Gesture>({ kind: "none" });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const lastTap = useRef(0);
  const close = useRef(onClose);
  close.current = onClose;

  const go = useCallback((step: number) => {
    if (!many) return;
    onIndex((index + step + items.length) % items.length);
  }, [index, items.length, many, onIndex]);

  // A new photo starts unzoomed.
  useEffect(() => {
    setZoom({ scale: 1, x: 0, y: 0 });
    setDrag({ x: 0, y: 0 });
  }, [index]);

  // The ones either side load while this one is looked at.
  useEffect(() => {
    for (const step of [1, -1]) {
      const next = items[(index + step + items.length) % items.length];
      if (next && next.type === "image") new Image().src = next.src;
    }
  }, [index, items]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") leave();
      else if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go]); // eslint-disable-line react-hooks/exhaustive-deps

  // The page behind stays still.
  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = before; };
  }, []);

  // Back (Android's back button, or the browser's) closes the viewer instead
  // of leaving the page: the viewer has a history entry of its own.
  const mark = useRef(`viewer-${Math.random().toString(36).slice(2)}`);
  useEffect(() => {
    const id = mark.current;
    window.history.pushState({ ...(window.history.state ?? {}), viewer: id }, "");
    const onPop = () => {
      if ((window.history.state as { viewer?: string } | null)?.viewer !== id) close.current();
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      // Closed some other way (a button, a deleted photo): take the entry back off.
      if ((window.history.state as { viewer?: string } | null)?.viewer === id) window.history.back();
    };
  }, []);

  function leave() {
    if ((window.history.state as { viewer?: string } | null)?.viewer === mark.current) window.history.back();
    else onClose();
  }

  const isImage = item?.type === "image";

  function onPointerDown(e: React.PointerEvent) {
    if (!isImage) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...pointers.current.values()];
    if (pts.length === 2) {
      gesture.current = { kind: "pinch", dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y), scale: zoom.scale };
      setDrag({ x: 0, y: 0 });
    } else if (pts.length === 1) {
      gesture.current = zoom.scale > 1
        ? { kind: "pan", x: e.clientX, y: e.clientY, tx: zoom.x, ty: zoom.y }
        : { kind: "swipe", x: e.clientX, y: e.clientY };
    }
  }

  function onPointerMove(e: React.PointerEvent) {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (g.kind === "pinch") {
      const pts = [...pointers.current.values()];
      if (pts.length < 2) return;
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const scale = Math.min(MAX_ZOOM, Math.max(1, g.scale * (dist / g.dist)));
      setZoom((z) => (scale === 1 ? { scale: 1, x: 0, y: 0 } : { ...z, scale }));
    } else if (g.kind === "pan") {
      setZoom((z) => ({ ...z, x: g.tx + e.clientX - g.x, y: g.ty + e.clientY - g.y }));
    } else if (g.kind === "swipe") {
      setDrag({ x: e.clientX - g.x, y: e.clientY - g.y });
    }
  }

  function onPointerUp(e: React.PointerEvent) {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (g.kind === "swipe") {
      const dx = e.clientX - g.x;
      const dy = e.clientY - g.y;
      setDrag({ x: 0, y: 0 });
      gesture.current = { kind: "none" };
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) return go(dx < 0 ? 1 : -1);
      if (dy > 100 && dy > Math.abs(dx)) return leave();
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) {
        // A double tap zooms in where it was tapped, or back out.
        const now = Date.now();
        if (now - lastTap.current < 300) {
          const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
          const cx = e.clientX - box.left - box.width / 2;
          const cy = e.clientY - box.top - box.height / 2;
          setZoom({ scale: 2.5, x: -cx * 1.5, y: -cy * 1.5 });
          lastTap.current = 0;
        } else lastTap.current = now;
      }
      return;
    }
    if (g.kind === "pan") {
      gesture.current = { kind: "none" };
      const now = Date.now();
      if (now - lastTap.current < 300) {
        setZoom({ scale: 1, x: 0, y: 0 });
        lastTap.current = 0;
      } else lastTap.current = now;
      return;
    }
    if (g.kind === "pinch") {
      // One finger left on the screen carries on moving the photo.
      const rest = [...pointers.current.values()][0];
      gesture.current = rest && zoom.scale > 1
        ? { kind: "pan", x: rest.x, y: rest.y, tx: zoom.x, ty: zoom.y }
        : { kind: "none" };
    }
  }

  if (!item) return null;
  const moving = gesture.current.kind !== "none";
  const fade = drag.y > 0 ? Math.max(0.4, 1 - drag.y / 400) : 1;
  const button = "rounded-full bg-black/50 p-2 text-white hover:bg-black/70";

  return createPortal(
    <div className="fixed inset-0 z-[60] flex flex-col bg-black text-white lg:flex-row" role="dialog" aria-modal="true" aria-label={t("Photo")}
      style={{ backgroundColor: `rgba(0,0,0,${fade})` }}>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div className="absolute inset-x-0 top-0 z-10 flex items-center gap-2 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-2">
          <button className={button} onClick={leave} aria-label={t("Close")}><X size={20} /></button>
          {many && <span className="rounded-full bg-black/50 px-2.5 py-1 text-xs tabular-nums">{index + 1} / {items.length}</span>}
          <span className="flex-1" />
          {item.link && (
            <a className={button} href={item.link} target="_blank" rel="noreferrer nofollow" aria-label={t("Open where it came from")} title={t("Open where it came from")}>
              <ExternalLink size={20} />
            </a>
          )}
        </div>

        <div
          className="flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden pb-[env(safe-area-inset-bottom)] select-none"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          {isImage
            ? (
              <img
                key={item.src}
                src={item.src}
                alt={item.alt ?? ""}
                draggable={false}
                referrerPolicy={item.link ? "no-referrer" : undefined}
                className="max-h-full max-w-full object-contain"
                style={{
                  transform: `translate(${zoom.x + drag.x}px, ${zoom.y + Math.max(0, drag.y)}px) scale(${zoom.scale})`,
                  transition: moving ? "none" : "transform 150ms ease-out",
                }}
              />
            )
            : <video key={item.src} src={item.src} controls autoPlay playsInline className="max-h-full max-w-full" />}
        </div>

        {many && (
          <>
            <button className={`${button} absolute top-1/2 left-2 -translate-y-1/2`} onClick={() => go(-1)} aria-label={t("Previous")}><ChevronLeft size={22} /></button>
            <button className={`${button} absolute top-1/2 right-2 -translate-y-1/2`} onClick={() => go(1)} aria-label={t("Next")}><ChevronRight size={22} /></button>
          </>
        )}
      </div>
      {aside && (
        <div data-mode="dark" className="max-h-[40vh] shrink-0 overflow-auto border-t border-white/10 bg-ink-50 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-ink-900 lg:max-h-none lg:w-96 lg:border-t-0 lg:border-l">
          {aside}
        </div>
      )}
    </div>,
    document.body,
  );
}
