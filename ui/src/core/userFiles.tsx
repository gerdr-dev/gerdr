/**
 * The person's own code in a panel: files in the panel's user/ui/ (beside its ui/; user/ is theirs and never in the
 * panel's git), compiled into its mount by Gerdr (internal/uisite: graph paths "user/…", MountInfo.user). A panel
 * offers a place for them (a way to show a page's subpages, a block) and the person's agent writes the file: a tree
 * chart, a grid, a filter, without the panel's author building each one and without an update of the panel touching it
 * (the person, 2026-12-18: 「我们是做不完的。我们要想一劳永逸的办法」).
 */
import { Component, useContext, useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { PanelKeyContext } from "./visible";
import { mountName, useMount } from "@/lib/mounts";

/** This panel's user/ui/ files under `dir` ("views/", or "" for all), as paths relative to user/ui/, sorted. Follows edits. */
export function useUserFiles(dir = ""): string[] {
  const key = useContext(PanelKeyContext);
  const { info } = useMount(key ?? "");
  const user = info?.user;
  return useMemo(() => {
    const d = dir && !dir.endsWith("/") ? dir + "/" : dir;
    return Object.keys(user ?? {})
      .filter((f) => f.startsWith(d))
      .sort();
  }, [user, dir]);
}

/**
 * Draws the default export of this panel's user/ui/ file `file` ("views/tree.tsx") with `props`. Loaded when drawn,
 * again when the file changes. A missing file or one that throws draws `fallback` (null by default) and is reported
 * like a page's error (`gerdr panel status`), so a broken view never takes the panel's page down.
 */
export function UserView({ file, props, fallback = null }: { file: string; props?: Record<string, unknown>; fallback?: ReactNode }) {
  const key = useContext(PanelKeyContext);
  const { info } = useMount(key ?? "");
  const url = info?.user?.[file];
  const [loaded, setLoaded] = useState<{ url: string; C: ComponentType<any> | null }>();
  useEffect(() => {
    if (!url) return;
    let off = false;
    import(/* @vite-ignore */ url).then(
      (m) => !off && setLoaded({ url, C: typeof m.default === "function" ? m.default : null }),
      (e) => {
        report(source(key, file), `${file}: ${e?.message ?? e}`, e?.stack);
        if (!off) setLoaded({ url, C: null });
      },
    );
    return () => void (off = true);
  }, [url, file]);
  // The one loaded before keeps showing while a changed file loads: no blink on every edit
  const C = loaded?.C;
  if (!url || !loaded || !C) return <>{fallback}</>;
  return (
    <Boundary key={loaded.url} source={source(key, file)} file={file} fallback={fallback}>
      <C {...props} />
    </Boundary>
  );
}

/** Where an error in `file` is reported from: its path in the panel's mount, so `gerdr panel status` lists it as the panel's. */
const source = (key: string | null, file: string) => `@m/${mountName(key ?? "")}/user/${file}`;
const report = (source: string, msg: string, stack?: string) => (window as any).__GERDR_REPORT__?.(source, msg, stack ?? "");

class Boundary extends Component<{ source: string; file: string; fallback: ReactNode; children: ReactNode }, { error: unknown }> {
  state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  componentDidCatch(e: Error) {
    report(this.props.source, `${this.props.file}: ${e?.message ?? e}`, e?.stack);
  }
  render() {
    return this.state.error ? this.props.fallback : this.props.children;
  }
}
