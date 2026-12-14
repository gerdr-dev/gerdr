import { t } from "./i18n";
import type { Config } from "./store/config";

// Match ext.PluginDefaults.For. A local change that agrees with the parent
// drops the override, so future changes to the parent flow through.
export function choice(ids: string[] | undefined, id: string) {
  if (!Array.isArray(ids)) return undefined;
  for (let i = ids.length - 1; i >= 0; i--) {
    if (ids[i] === id) return true;
    if (ids[i] === "-" + id) return false;
  }
  return undefined;
}

export function pluginLayers(rules: Config["agentPluginDefaults"], project: string, panel?: string) {
  return [
    { key: "global", label: t("agentPlugins.global") },
    { key: "project:" + project, label: t("agentPlugins.project") },
    ...(panel ? [{ key: "panel:" + panel, label: t("agentPlugins.panel") }] : []),
  ].map((s) => ({ ...s, ids: rules?.[s.key] }));
}

export function inherited(layers: ReturnType<typeof pluginLayers>, id: string) {
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i],
      enabled = choice(layer.ids, id);
    if (enabled !== undefined) return { enabled, label: layer.label };
  }
  return { enabled: false, label: "" };
}

// A session stores the complete selection. The create API expects only the
// differences from defaults, including explicit opt-outs for disabled plugins.
export function pluginOverrides(selected: string, layers: ReturnType<typeof pluginLayers>) {
  const enabled = new Set(selected.split(",").filter(Boolean));
  const names = new Set(enabled);
  for (const { ids } of layers) {
    if (Array.isArray(ids)) for (const id of ids) names.add(id.replace(/^-/, ""));
  }
  const changes: string[] = [];
  for (const id of names) {
    const want = enabled.has(id);
    if (want !== inherited(layers, id).enabled) changes.push(want ? id : "-" + id);
  }
  return changes.length ? changes : undefined;
}
