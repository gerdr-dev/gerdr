import { expect, test } from "bun:test";
import { pluginLayers, pluginOverrides } from "../../ui/src/lib/pluginDefaults";

const rules = {
  global: ["cloudflare"],
  "project:my": ["-cloudflare", "threejs"],
  "panel:my/board": ["cloudflare", "-threejs"],
};

test("new tabs preserve enabled and disabled plugins over the destination defaults", () => {
  const panel = pluginLayers(rules, "my", "my/board");
  expect(pluginOverrides("threejs,music", panel)).toEqual(["threejs", "music", "-cloudflare"]);
  expect(pluginOverrides("", panel)).toEqual(["-cloudflare"]);
  expect(pluginOverrides("cloudflare", panel)).toBeUndefined();
});

test("the same saved selection needs different overrides in Code and another project", () => {
  expect(pluginOverrides("threejs", pluginLayers(rules, "my"))).toBeUndefined();
  expect(pluginOverrides("threejs", pluginLayers(rules, "other"))).toEqual(["threejs", "-cloudflare"]);
});
