import { useRef, useState, type ComponentProps, type MouseEvent, type PointerEvent } from "react";
import type { DropdownMenuContent } from "./dropdown-menu";

/** Let a touch pan start on a menu trigger. A tap opens it on release. */
export function useTouchMenu(onPress?: () => void) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const touchPress = useRef(false);
  const onInteractOutside: ComponentProps<typeof DropdownMenuContent>["onInteractOutside"] = (e) => {
    // The trigger owns the toggle. Dismissing on its touch down would reopen the menu on the click.
    const target = e.detail.originalEvent.target;
    if (target instanceof Node && trigger.current?.contains(target)) e.preventDefault();
  };

  return {
    rootProps: { open, onOpenChange: setOpen },
    triggerProps: {
      ref: trigger,
      onPointerDown(e: PointerEvent<HTMLButtonElement>) {
        onPress?.();
        touchPress.current = e.pointerType === "touch";
        if (touchPress.current) e.preventDefault(); // Skip Radix's default pointerdown toggle.
      },
      onPointerCancel() {
        touchPress.current = false;
      },
      onClick(e: MouseEvent<HTMLButtonElement>) {
        if (touchPress.current || e.detail === 0) setOpen((wasOpen) => !wasOpen);
        touchPress.current = false;
      },
    },
    onInteractOutside,
  };
}
