"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { TweakState, TournamentKey, Division } from "@/lib/types";
import { TOURNAMENTS, TOURNAMENT_ORDER } from "@/lib/tournaments";
import { EXPORT_PRESETS, exportSvgElement, type ExportPreset } from "@/lib/export-svg";
import { encodeState } from "@/lib/url-state";
import { UploadProgressModal, type BatchItem, type BatchDestination, type IntakeStatus } from "./upload-progress-modal";

interface Props {
  svgRef: React.RefObject<SVGSVGElement | null>;
  filename: string;
  tweaks: TweakState;
  viz: string;
}

type Feedback = { kind: "ok" | "error"; message: string } | null;

const DIVISIONS_ORDER: Division[] = ["men", "women"];

/** Matches the menu's w-64, plus a margin. */
const MENU_WIDTH = 272;

const LOCKED_MESSAGE = "This browser isn't unlocked for exports. Enter the print export token, then export again.";

function MenuHeading({ children }: { children: React.ReactNode }) {
  return (
    <div className="px-2.5 pt-2 pb-1 text-[9px] font-bold tracking-[0.18em] text-white/35 uppercase">{children}</div>
  );
}

/**
 * Unified Export menu: in-browser SVG exports, server (Puppeteer) renders,
 * and the batch series-to-Drive pipeline.
 */
export function PrintControls({ svgRef, filename, tweaks, viz }: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  // When the toolbar wraps, the button sits at the left edge and a right-aligned
  // menu would open underneath the sidebar.
  const [alignLeft, setAlignLeft] = useState(false);

  // unlock form (sets the HTTP-only auth cookie for this browser)
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [token, setToken] = useState("");
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);

  // batch modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [items, setItems] = useState<BatchItem[]>([]);
  const [logs, setLogs] = useState<string[]>([]);
  const [destination, setDestination] = useState<BatchDestination | null>(null);
  const [intakes, setIntakes] = useState<IntakeStatus[]>([]);
  const [batchError, setBatchError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (!feedback) return;
    const t = setTimeout(() => setFeedback(null), feedback.kind === "ok" ? 2500 : 7000);
    return () => clearTimeout(t);
  }, [feedback]);

  const unlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (unlocking || !token.trim()) return;
    setUnlocking(true);
    setUnlockError(null);
    try {
      const res = await fetch("/api/print-auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || `Unlock failed (${res.status})`);
      }
      setToken("");
      setUnlockOpen(false);
      setModalOpen(false);
      setFeedback({ kind: "ok", message: "Unlocked. You can export now." });
    } catch (err) {
      setUnlockError(err instanceof Error ? err.message : "Unlock failed");
    } finally {
      setUnlocking(false);
    }
  };

  const clientExport = useCallback(
    async (preset: ExportPreset) => {
      const svg = svgRef.current;
      if (!svg || busy) return;
      setOpen(false);
      setBusy(true);
      try {
        const saved = await exportSvgElement(svg, filename, preset);
        setFeedback({ kind: "ok", message: `Saved ${saved}` });
      } catch (err) {
        setFeedback({ kind: "error", message: err instanceof Error ? err.message : "Export failed" });
      } finally {
        setBusy(false);
      }
    },
    [svgRef, filename, busy]
  );

  const serverExport = useCallback(
    async (size: "A" | "18x24") => {
      if (busy) return;
      setOpen(false);
      setBusy(true);
      try {
        const params = encodeState(tweaks, viz === "gallery" ? "poster" : (viz as never));
        const res = await fetch(`/api/generate-print?${params}&format=png&dpi=300&size=${size}`);
        if (res.status === 401) {
          setUnlockOpen(true);
          throw new Error(LOCKED_MESSAGE);
        }
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.message || `Server render failed (${res.status})`);
        }
        const blob = await res.blob();
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = res.headers.get("Content-Disposition")?.match(/filename="(.+)"/)?.[1] || `${filename}-${size}.png`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        setFeedback({ kind: "ok", message: `Saved ${a.download}` });
      } catch (err) {
        setFeedback({ kind: "error", message: err instanceof Error ? err.message : "Server render failed" });
      } finally {
        setBusy(false);
      }
    },
    [busy, tweaks, viz, filename]
  );

  const exportToDrive = useCallback(async (scope: "tournament" | "series") => {
    if (running) return;
    setOpen(false);

    const combos = DIVISIONS_ORDER.flatMap((division) =>
      TOURNAMENT_ORDER.filter((t) => scope === "series" || t === tweaks.tournament).map((tournament) => ({ tournament, division }))
    );
    const sizes: ("A" | "18x24")[] = ["A", "18x24"];

    setItems(
      combos.flatMap((c) =>
        sizes.map((s) => ({
          key: `${c.tournament}-${c.division}-${s}`,
          fileName: `${c.tournament} · ${c.division} · ${s}.png`,
          status: "pending" as const,
        }))
      )
    );
    setLogs([]);
    setDestination(null);
    setIntakes([]);
    setBatchError(null);
    setModalOpen(true);
    setRunning(true);

    // Every tweak except the per-combo tournament/division — forgetting one
    // here silently exports with its default (the ballPlacement bug).
    const settings = {
      indicator: tweaks.indicator,
      ballPlacement: tweaks.ballPlacement,
      perRow: tweaks.perRow,
      showNat: tweaks.showNat,
      showScore: tweaks.showScore,
      paperMode: tweaks.paperMode,
    };

    // Two 4-combination chunks per f1app's Vercel-safe batch sizing.
    const chunks: { tournament: TournamentKey; division: Division }[][] = [combos.slice(0, 4), combos.slice(4, 8)].filter(
      (chunk) => chunk.length > 0
    );

    try {
      for (const chunk of chunks) {
        const res = await fetch("/api/generate-print/batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            combinations: chunk.map((c) => ({ ...c, clientKey: `${c.tournament}-${c.division}` })),
            settings,
            sizes,
          }),
        });
        if (res.status === 401) {
          setUnlockOpen(true);
          throw new Error(LOCKED_MESSAGE);
        }
        if (!res.ok || !res.body) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.message || `Batch request failed (${res.status})`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            const line = frame.split("\n").find((l) => l.startsWith("data: "));
            if (!line) continue;
            let event: Record<string, unknown>;
            try {
              event = JSON.parse(line.slice(6));
            } catch {
              continue;
            }
            if (event.type === "item") {
              setItems((prev) =>
                prev.map((item) =>
                  item.key === event.key
                    ? {
                        ...item,
                        fileName: (event.fileName as string) || item.fileName,
                        status: event.status as BatchItem["status"],
                        overwritten: Boolean(event.overwritten),
                        driveLink: (event.driveLink as string) ?? item.driveLink,
                        error: (event.error as string) ?? undefined,
                      }
                    : item
                )
              );
            } else if (event.type === "log") {
              setLogs((prev) => [...prev, String(event.message)]);
            } else if (event.type === "intake") {
              const next: IntakeStatus = {
                status: event.status as IntakeStatus["status"],
                message: String(event.message),
              };
              // One row per chunk: "active" replaces the previous row for the
              // running chunk; settled states append-or-replace it.
              setIntakes((prev) => {
                const last = prev[prev.length - 1];
                if (last && last.status === "active") return [...prev.slice(0, -1), next];
                return [...prev, next];
              });
            } else if (event.type === "complete" && event.drive) {
              const drive = event.drive as Record<string, unknown>;
              setDestination({
                folderLink: String(drive.folderLink),
                folderPath: (drive.folderPath as string[]) || [],
                folderId: String(drive.folderId),
              });
            } else if (event.type === "error") {
              setBatchError(String(event.error));
            }
          }
        }
      }
    } catch (err) {
      setBatchError(err instanceof Error ? err.message : "Batch export failed");
    } finally {
      setRunning(false);
    }
  }, [running, tweaks]);

  return (
    <div ref={wrapRef} className="relative">
      <button
        onClick={() => {
          const left = wrapRef.current?.getBoundingClientRect().left ?? 0;
          setAlignLeft(left + MENU_WIDTH <= window.innerWidth);
          setOpen((v) => !v);
        }}
        disabled={busy}
        aria-haspopup="menu"
        aria-expanded={open}
        className="interactive-lift flex items-center gap-2 px-3 py-1.5 rounded-md text-[11px] font-semibold tracking-wide transition-colors accent-active hover:brightness-110 disabled:opacity-60"
      >
        {busy ? (
          <>
            <span className="inline-block w-3 h-3 rounded-full border-2 border-white/30 border-t-white animate-spin" />
            Exporting…
          </>
        ) : (
          <>
            Export
            <svg width="8" height="5" viewBox="0 0 10 6" fill="none" aria-hidden="true">
              <path d="M1 1l4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </>
        )}
      </button>

      {open && (
        <div role="menu" className={`glass-panel absolute ${alignLeft ? "left-0" : "right-0"} top-full mt-2 w-64 rounded-lg p-1.5 z-50`}>
          <MenuHeading>In browser</MenuHeading>
          {EXPORT_PRESETS.map((preset) => (
            <button
              key={preset.id}
              role="menuitem"
              onClick={() => clientExport(preset)}
              className="interactive-lift w-full text-left px-2.5 py-1.5 rounded-md hover:bg-white/10"
            >
              <div className="text-[11px] font-semibold text-white">{preset.label}</div>
              <div className="text-[10px] text-white/50">{preset.description}</div>
            </button>
          ))}

          <MenuHeading>Server render</MenuHeading>
          <button
            role="menuitem"
            onClick={() => serverExport("A")}
            className="interactive-lift w-full text-left px-2.5 py-1.5 rounded-md hover:bg-white/10"
          >
            <div className="text-[11px] font-semibold text-white">PNG · A size (300 DPI)</div>
            <div className="text-[10px] text-white/50">ISO A-series ratio · 7128×10104 — Prodigi-ready</div>
          </button>
          <button
            role="menuitem"
            onClick={() => serverExport("18x24")}
            className="interactive-lift w-full text-left px-2.5 py-1.5 rounded-md hover:bg-white/10"
          >
            <div className="text-[11px] font-semibold text-white">PNG · 18×24 (300 DPI)</div>
            <div className="text-[10px] text-white/50">3:4 ratio · 5400×7200 — Prodigi-ready</div>
          </button>

          <MenuHeading>Pipeline</MenuHeading>
          <button
            role="menuitem"
            onClick={() => exportToDrive("tournament")}
            className="interactive-lift w-full text-left px-2.5 py-1.5 rounded-md hover:bg-white/10"
          >
            <div className="text-[11px] font-semibold text-white">Export {TOURNAMENTS[tweaks.tournament].name} to Drive</div>
            <div className="text-[10px] text-white/50">Men&apos;s and women&apos;s only · 4 files → prodigi intake</div>
          </button>
          <button
            role="menuitem"
            onClick={() => exportToDrive("series")}
            className="interactive-lift w-full text-left px-2.5 py-1.5 rounded-md hover:bg-white/10"
          >
            <div className="text-[11px] font-semibold text-white">Export series to Drive</div>
            <div className="text-[10px] text-white/50">All 8 posters · A.png + 18×24.png → prodigi intake</div>
          </button>
          <button
            role="menuitem"
            onClick={() => {
              setOpen(false);
              setUnlockOpen(true);
            }}
            className="interactive-lift w-full text-left px-2.5 py-1.5 rounded-md hover:bg-white/10"
          >
            <div className="text-[11px] font-semibold text-white">Unlock exports</div>
            <div className="text-[10px] text-white/50">Once per browser · needs the print export token</div>
          </button>
        </div>
      )}

      {feedback && (
        <div
          role="status"
          className={`glass-panel absolute ${alignLeft ? "left-0" : "right-0"} top-full mt-2 px-3 py-2 rounded-lg text-[11px] font-medium whitespace-nowrap z-50 ${
            feedback.kind === "ok" ? "text-emerald-300" : "text-red-300"
          }`}
        >
          {feedback.message}
        </div>
      )}

      <UploadProgressModal
        open={modalOpen}
        running={running}
        items={items}
        logs={logs}
        destination={destination}
        intakes={intakes}
        error={batchError}
        onClose={() => setModalOpen(false)}
      />

      {unlockOpen &&
        createPortal(
          <div className="fixed inset-0 z-[110] flex items-center justify-center p-4">
            <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setUnlockOpen(false)} />
            <form
              onSubmit={unlock}
              role="dialog"
              aria-modal="true"
              aria-labelledby="unlock-title"
              className="glass-panel relative w-full max-w-sm rounded-xl p-5"
            >
              <h2 id="unlock-title" className="text-[13px] font-semibold text-white">Unlock exports in this browser</h2>
              <label htmlFor="print-export-token" className="block mt-3 mb-1 text-[11px] text-white/70">
                Print export token
              </label>
              <input
                id="print-export-token"
                name="print-export-token"
                type="password"
                autoComplete="off"
                autoFocus
                value={token}
                onChange={(e) => setToken(e.target.value)}
                className="w-full rounded-md bg-white/10 px-3 py-2 text-[12px] text-white outline-none focus:ring-2 focus:ring-white/40"
              />
              <p className="mt-2 text-[10px] text-white/50">
                PRINT_EXPORT_TOKEN in this app&apos;s Vercel environment variables. Lasts a year.
              </p>
              {unlockError && <p role="alert" className="mt-2 text-[11px] text-red-300">{unlockError}</p>}
              <div className="mt-4 flex justify-end gap-2">
                <button type="button" onClick={() => setUnlockOpen(false)} className="px-3 py-1.5 rounded-md text-[11px] font-semibold text-white/70 hover:bg-white/10">
                  Cancel
                </button>
                <button type="submit" disabled={unlocking || !token.trim()} className="accent-active px-3 py-1.5 rounded-md text-[11px] font-semibold disabled:opacity-60">
                  {unlocking ? "Checking…" : "Unlock"}
                </button>
              </div>
            </form>
          </div>,
          document.body
        )}
    </div>
  );
}
