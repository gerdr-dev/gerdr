"use client"

import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { prefOf, useStore } from "@/lib/store"
import { isPhone, useVvhStyle } from "@/lib/phone"
import { toast, Toaster as Sonner, type ExternalToast, type ToasterProps } from "sonner"

/**
 * On a phone, a note with nothing to press or read twice ("copied", "saved") is a small pill above the composer, like
 * Android's own toast, and touches go through it: the full-width card at the top covered the title bar and its buttons
 * for four seconds (user report). Errors, and cards with a button or a description, stay at the top as cards.
 *
 * Done by giving the toast its own position, here, so that every caller gets it (panels and the chat package share this
 * `toast`). Restyling it by CSS alone would leave it in the top cards' stack, where sonner blanks a card behind a newer
 * one. A plain `toast("…")` can't be reached this way and stays a card: for a note use `toast.message("…")`.
 */
const KINDS = ["success", "info", "message"] as const
type Notes = Pick<typeof toast, (typeof KINDS)[number]>
// Sonner's own functions, kept on `toast` so a hot reload of this file wraps them again instead of the wrappers
const shared = toast as typeof toast & { gerdrOriginals?: Notes }
const originals = (shared.gerdrOriginals ??= { success: toast.success, info: toast.info, message: toast.message })
for (const kind of KINDS) {
  toast[kind] = (message, data) => originals[kind](message, isNote(data) ? { duration: 2500, ...data, position: "bottom-center" } : data)
}

function isNote(d: ExternalToast = {}) {
  return isPhone() && !d.position && !d.action && !d.cancel && !d.description && !d.closeButton && d.duration !== Infinity
}

const Toaster = ({ ...props }: ToasterProps) => {
  const theme = useStore((s) => prefOf(s, "theme"))
  // For the phone's pill (index.css): iOS keeps the page's bottom under the keyboard
  const vvh = useVvhStyle()

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4 text-bad" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
          // Sonner's 356px wraps an inbox card's question (a few lines of Chinese) into a narrow column that is hard
          // to read (user report). Under 600px sonner goes full width by itself, so this only touches wider screens.
          "--width": "480px",
          // A modal dialog (Radix) puts pointer-events: none on <body> while open, and the toaster lives under body:
          // without this a toast shown over Settings could not be tapped, closed or swiped away
          pointerEvents: "auto",
          ...vvh,
        } as React.CSSProperties
      }
      // An error is told apart by its icon in the bad token and nothing else: the whole text and border in red was
      // loud enough that the user asked for it to be toned down, and the text reads better in the normal colour
      {...props}
    />
  )
}

export { Toaster }
