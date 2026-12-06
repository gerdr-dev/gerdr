import * as React from "react"
import { cn } from "@/lib/utils"
import { XIcon } from "lucide-react"
import { Dialog as DialogPrimitive } from "radix-ui"

import { Button } from "@/components/ui/button"

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

// Keeps a dialog's overlay and frame on their own compositing layer for as long as they're open, not just while the
// enter animation runs. When the animation ended, Chromium dropped those layers and repainted them into the page's;
// an Android phone composited one frame before that repaint landed: the chat at full brightness with only the
// viewer's scroll box (a layer of its own) on top, text on text, ~200ms after opening anything in the file viewer.
// Inline, not a class: a class compiled a frame late by Tailwind browser would change the layers mid-animation.
// opacity, not transform: a transform layer blurs a dialog's text in WebKit (see the centering note below).
export const keepLayer: React.CSSProperties = { willChange: "opacity" }

// Keeps a dialog / sheet out of the picture for its first two frames, then shows it, mid-way into its enter animation.
// Seen on Android (a user's recording, the phone drawer and Settings, rarely): the very first frame after mounting
// drew the box's composited sub-layers (its scroll boxes, their text) at their final place at full opacity, while the
// box's own layer (its background) and the overlay were missing; the next frames were the normal fade from 0. That
// is most likely the compositor drawing the new child layers before the animated parent's layer and effect were in place, the
// mirror of the end-of-animation frame keepLayer fixes. Desktop Chrome never shows it (docs/dev/TAILWIND.md). Hiding
// only that frame works whatever the layers do: visibility:hidden paints nothing at all, so no layer has anything to
// show. Opacity / transform / clip-path wouldn't do: they are the very ancestor effects that frame dropped.
// visibility:hidden also refuses focus, so Radix's autofocus on open is held back and done once the box shows.
const held = new WeakSet<HTMLElement>()
export function useHoldFirstFrames<T extends HTMLElement>(ref: React.Ref<T> | undefined, onOpenAutoFocus: ((e: Event) => void) | undefined) {
  const setRef = React.useCallback(
    (node: T | null) => {
      if (typeof ref === "function") ref(node)
      else if (ref) (ref as React.RefObject<T | null>).current = node
      // Once per mount: a ref passed inline makes React call this again on every render
      if (!node || held.has(node)) return
      held.add(node)
      node.style.visibility = "hidden"
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          node.style.visibility = ""
          if (node.dataset.focusOnShow === undefined) return
          delete node.dataset.focusOnShow
          if (!node.contains(document.activeElement)) focusFirst(node)
        })
      )
    },
    [ref]
  )
  const onAutoFocus = (e: Event) => {
    onOpenAutoFocus?.(e)
    const node = e.currentTarget as HTMLElement | null
    if (e.defaultPrevented || !node || node.style.visibility !== "hidden") return
    e.preventDefault()
    node.dataset.focusOnShow = ""
  }
  return { ref: setRef, onOpenAutoFocus: onAutoFocus }
}

// What Radix's FocusScope does on mount: the first tabbable element that isn't a link, else the box itself
function focusFirst(node: HTMLElement) {
  const first = [...node.querySelectorAll<HTMLElement>("button, input, select, textarea, [tabindex]")].find(
    (el) => el.tabIndex >= 0 && !el.hasAttribute("disabled") && el.getClientRects().length > 0
  )
  const el = first ?? node
  el.focus({ preventScroll: true })
  if (el instanceof HTMLInputElement) el.select()
}

function DialogOverlay({
  className,
  style,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-black/50 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0",
        className
      )}
      style={{ ...keepLayer, ...style }}
      {...props}
    />
  )
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  onInteractOutside,
  onOpenAutoFocus,
  style,
  ref,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean
}) {
  const hold = useHoldFirstFrames(ref, onOpenAutoFocus)
  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          // Not centred with translate(-50%,-50%): an odd width / height lands on half a pixel and WebKit blurs the
          // whole dialog's text. One column that may shrink (minmax(0,1fr)): an implicit column grows to its widest
          // child's min-content (a one-line truncated name, a long address), which pushed dialogs past a phone's
          // screen, off centre with no right margin (reported twice).
          "fixed inset-0 z-50 m-auto grid h-fit grid-cols-[minmax(0,1fr)] content-start w-full max-w-[calc(100%-2rem)] gap-4 rounded-xl border bg-background p-6 shadow-lg duration-200 outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 sm:max-w-lg",
          className
        )}
        // The app's long-press / right-click menu (AppContextMenu) lives outside the dialog: picking "copy image" in
        // it must not count as clicking outside and close the dialog under it. Same for a toast: closing or swiping
        // one away is about the toast, not the dialog
        onInteractOutside={(e) => {
          if ((e.target as Element | null)?.closest?.("[data-app-context-menu],[data-sonner-toaster]")) e.preventDefault()
          onInteractOutside?.(e)
        }}
        style={{ ...keepLayer, ...style }}
        {...props}
        {...hold}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            className="absolute top-4 right-4 rounded-xs opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none data-[state=open]:bg-accent data-[state=open]:text-muted-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
          >
            <XIcon />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2 text-center sm:text-left", className)}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">Close</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-lg leading-none font-semibold", className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
