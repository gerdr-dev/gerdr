import { edition } from "@/lib/edition";
import { useStore } from "@/lib/store";

/**
 * An edition can start with less on screen: some panels on the rail, some pages of Settings (edition.json "simple").
 * The rest is one switch away (Settings → General, config.json `advanced`), and nothing is turned off by not being
 * shown. Undefined: everything is shown, as in Gerdr.
 */
export function useSimple() {
  const advanced = useStore((s) => s.config.advanced);
  return advanced ? undefined : (edition?.simple ?? undefined);
}
