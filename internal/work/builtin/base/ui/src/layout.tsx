import { House } from "lucide-react";
import { Outlet } from "react-router";
import { PagesView, type PagesMenu } from "@gerdr/core";
import { project } from "./lib/gerdr";

// The menu is the list on the left; its pages open as panes beside it, with conversations, browsers and terminals, split
// any way the person likes. Add pages in src/pages/ (file name = path) and links here. A list of your own instead of a
// menu: core CodeView (AGENTS.md, "Splits").

const MENU: PagesMenu = [{ title: project, items: [{ to: "/", label: "首页", icon: <House /> }] }];

export default function Layout() {
  return (
    <PagesView menu={MENU}>
      <Outlet />
    </PagesView>
  );
}
