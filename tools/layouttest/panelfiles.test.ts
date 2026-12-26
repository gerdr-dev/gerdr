// bun test tools/layouttest/panelfiles.test.ts
import { expect, test } from "bun:test";
import { pageOfFile, parseFilePages } from "../../ui/src/lib/panelFiles";

const files = parseFilePages({ "user/notes/*.md": "/n/*", "README.md": "/about", "bad/*": 3 });
const panels = [{ key: "default/x" }, { key: "default/content", dir: "/g/panels/content", files }];
const page = (p: string) => pageOfFile(p, panels)?.path;

test("a panel's file is its page", () => {
  expect(files?.length).toBe(2);
  expect(pageOfFile("/g/panels/content/user/notes/n84.md", panels)).toEqual({ key: "default/content", path: "/n/n84" });
  expect(page("/g/panels/content/README.md")).toBe("/about");
  expect(page("/g/panels/content/user/notes/a b$&.md")).toBe("/n/a%20b%24%26");
});

test("anything else stays a file", () => {
  for (const p of ["/g/panels/content/user/notes/.images/n1.md", "/g/panels/content/user/notes/.md", "/g/panels/content/user/notes/n1.png", "/g/panels/content2/user/notes/n1.md", "/x/user/notes/n1.md"])
    expect(page(p)).toBeUndefined();
});

test("Windows paths", () => {
  expect(pageOfFile("C:\\g\\content\\user\\notes\\n1.md", [{ key: "k", dir: "C:\\g\\content", files }])?.path).toBe("/n/n1");
});
