import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/**
 * Items of a menu folded behind one line, unfolded in place: a submenu to the side has no room on a phone and was cut
 * off. For what is needed now and then, so the menu stays short without losing it.
 */
export function MenuFold({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <DropdownMenuItem onSelect={(e) => (e.preventDefault(), setOpen((v) => !v))}>
        {icon} {label}
        <ChevronDown className={cn("ml-auto transition-transform", open && "rotate-180")} />
      </DropdownMenuItem>
      {open && <div className="ml-3 border-l pl-1">{children}</div>}
    </>
  );
}
