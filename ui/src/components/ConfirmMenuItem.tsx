import type { ComponentType, ReactNode } from "react";
import { useEffect, useState } from "react";
import type { CodeMenuItem } from "@/lib/codeMenu";

const ARMED_MS = 3000;

type ItemProps = {
  variant?: "default" | "destructive";
  disabled?: boolean;
  onSelect?: (e: Event) => void;
  children?: ReactNode;
};

/**
 * One of a panel's items (CodeMenuItem) in a menu of ours; `as` is that menu's item component. With `confirm`, the
 * first pick keeps the menu open and turns the item into that text in red, and only the second runs it: a stray click
 * in a short menu (忽略所有 right under the items one opens it for) did something that can't be undone. Not picked
 * again within 3 seconds it goes back, as ConfirmDelete does; closing the menu unmounts it, which resets it too.
 */
export function ConfirmMenuItem({ as: Item, item, truncate }: { as: ComponentType<ItemProps>; item: CodeMenuItem; truncate?: boolean }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const id = setTimeout(() => setArmed(false), ARMED_MS);
    return () => clearTimeout(id);
  }, [armed]);
  const label = armed ? item.confirm : item.label;
  return (
    <Item
      disabled={item.disabled}
      variant={armed || item.danger ? "destructive" : "default"}
      onSelect={(e) => {
        if (item.confirm && !armed) {
          e.preventDefault();
          setArmed(true);
        } else item.onSelect?.();
      }}
    >
      {item.icon} {truncate ? <span className="truncate">{label}</span> : label}
    </Item>
  );
}

/** A menu item's `count` after its label, telling what is folded under it without unfolding. */
export function MenuCount({ n }: { n?: number }) {
  if (!n) return null;
  return <span className="min-w-4 rounded-full bg-foreground/10 px-1 text-center text-[10px] leading-4 text-muted-foreground tabular-nums">{n}</span>;
}
