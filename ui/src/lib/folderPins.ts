import { useMemo } from "react";
import { get, setConfig, useStore } from "./store";

// Folders the person keeps at the top of the new-conversation page's folder list (config.pinnedFolders). One list for
// all their devices, and for every list a folder is in, Code's workspaces and a panel's repositories alike: a pin says
// "I work here a lot", which is the same wherever a conversation starts.

/** Written by hand (`gerdr config add pinnedFolders ~/dev/x`) they may be "~/…" or end in a slash; the lists' aren't. */
const full = (p: string, home: string) => (home && /^~([\\/]|$)/.test(p) ? home + p.slice(1) : p).replace(/([^\\/:])[\\/]+$/, "$1");

/** The pinned folders, in full, the first on top. */
export function useFolderPins(): string[] {
  const saved = useStore((s) => s.config.pinnedFolders);
  const home = useStore((s) => s.home);
  return useMemo(() => (saved ?? []).map((p) => full(p, home)), [saved, home]);
}

export function setFolderPins(change: (pins: string[]) => string[]) {
  const { config, home } = get();
  setConfig({ pinnedFolders: change((config.pinnedFolders ?? []).map((p) => full(p, home))) });
}

/** Pin a folder, above the ones already pinned, or take its pin off. */
export const toggleFolderPin = (cwd: string) => setFolderPins((pins) => (pins.includes(cwd) ? pins.filter((p) => p !== cwd) : [cwd, ...pins]));

/** `dirs` with the pinned ones first; the others keep their order. */
export function pinnedFirst<T extends { cwd: string }>(dirs: T[], pins: string[]): T[] {
  const at = (d: T) => (pins.includes(d.cwd) ? pins.indexOf(d.cwd) : pins.length);
  return [...dirs].sort((a, b) => at(a) - at(b));
}

// Pins began on phones only, each phone with its own per project or panel (PhoneWorkspacePicker, 2026-12-13), and got lost
// with the page they were on. What this device still has moves into the shared list, once the config is here to be added to.
const OLD = "gerdr.workspacePins.";
const stop = useStore.subscribe((s) => {
  if (!s.ready || s.authError) return;
  stop();
  try {
    const keys = Object.keys(localStorage).filter((k) => k.startsWith(OLD));
    const old = keys.flatMap((k) => JSON.parse(localStorage.getItem(k) || "[]") as string[]).filter((p) => typeof p === "string");
    if (old.length) setFolderPins((pins) => [...new Set([...pins, ...old])]);
    for (const k of keys) localStorage.removeItem(k);
  } catch {}
});
