"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";

import { cn } from "@/lib/utils";

const Dialog = DialogPrimitive.Root;

const DialogTrigger = DialogPrimitive.Trigger;

const DialogPortal = DialogPrimitive.Portal;

const DialogClose = DialogPrimitive.Close;

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      "fixed inset-0 z-50 bg-black/80  data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 print:hidden",
      className,
    )}
    {...props}
  />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

/** A click on a toast is not a click outside the dialog. */
function keepOpenForToasts(e: { target: EventTarget | null; preventDefault: () => void }) {
  if ((e.target as HTMLElement | null)?.closest?.("[data-sonner-toaster]")) e.preventDefault();
}

interface DialogContentProps extends React.ComponentPropsWithoutRef<
  typeof DialogPrimitive.Content
> {
  /** Classes for the scrolling area inside the frame, e.g. "p-0" for a dialog that sets its own padding. */
  bodyClassName?: string;
}

/**
 * The app's one dialog frame. It never grows past the window: the body scrolls inside it while DialogHeader and
 * DialogFooter stay in view. Radix supplies role="dialog", aria-modal behaviour, the focus trap and Escape.
 */
const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  DialogContentProps
>(({ className, bodyClassName, children, onPointerDownOutside, ...props }, ref) => (
  <DialogPortal>
    <DialogOverlay />
    <DialogPrimitive.Content
      ref={ref}
      aria-modal="true"
      onPointerDownOutside={(e) => {
        keepOpenForToasts(e);
        onPointerDownOutside?.(e);
      }}
      className={cn(
        // Base (screen): a centered modal pinned to the viewport via fixed
        // positioning + a translate-based center trick.
        //
        // Print: `position: fixed` content is re-anchored to *every* printed
        // page's own containing block, and doesn't contribute to the
        // in-flow height the print engine uses to decide how many pages to
        // lay out. For a dialog taller than one page, that combination
        // causes real content loss / overlap at page breaks — e.g. a
        // letterhead header "fixed" at top:50% translated gets clipped or
        // repainted over body content instead of the dialog flowing
        // normally across pages. Printable dialogs (see
        // DischargeSummaryModal, BillModal) rely on this print: override to
        // paginate correctly, so every Dialog gets it for free here rather
        // than each call site re-deriving it.
        "fixed left-[50%] top-[calc(50%+var(--sim-strip-h)/2)] z-50 flex max-h-[calc(100dvh-var(--sim-strip-h)-1rem)] w-[calc(100%-1rem)] max-w-lg translate-x-[-50%] translate-y-[-50%] flex-col overflow-hidden rounded-lg border bg-background shadow-lg duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 print:static print:left-auto print:top-auto print:z-auto print:block print:max-h-none print:w-auto print:max-w-none print:translate-x-0 print:translate-y-0 print:transform-none print:overflow-visible print:border-0 print:shadow-none",
        className,
      )}
      {...props}
    >
      <div
        data-dialog-body=""
        className={cn(
          "flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overflow-x-hidden overscroll-contain p-4 sm:p-6 [&>*]:min-w-0 [&>*]:shrink-0 print:block print:overflow-visible",
          bodyClassName,
        )}
      >
        {children}
      </div>
      <DialogPrimitive.Close className="absolute right-3 top-3 z-20 grid h-7 w-7 place-items-center rounded-sm opacity-70 ring-offset-background cursor-pointer transition-opacity hover:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none print:hidden">
        <X className="h-4 w-4" />
        <span className="sr-only">Close</span>
      </DialogPrimitive.Close>
    </DialogPrimitive.Content>
  </DialogPortal>
));
DialogContent.displayName = DialogPrimitive.Content.displayName;

/** A dialog that fills the window below the simulation strip (the bed board). */
const DialogFullScreen = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content>
>(({ className, ...props }, ref) => (
  <DialogPortal>
    <DialogOverlay />
    <DialogPrimitive.Content
      ref={ref}
      aria-modal="true"
      // Focus the board, not its first hint button: that would open a tooltip, which then takes the first Escape.
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        (e.currentTarget as HTMLElement).focus();
      }}
      className={cn(
        "fixed inset-x-0 bottom-0 top-[var(--sim-strip-h)] z-50 flex flex-col bg-background focus:outline-none",
        className,
      )}
      {...props}
    />
  </DialogPortal>
));
DialogFullScreen.displayName = "DialogFullScreen";

/* The negative margins let the pinned header and footer cover the body's padding (p-4 sm:p-6). */
const DialogHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "sticky -top-4 z-10 -mx-4 -mt-4 flex flex-col space-y-1.5 border-b border-border bg-background px-4 pb-3 pr-12 pt-4 text-left sm:-top-6 sm:-mx-6 sm:-mt-6 sm:px-6 sm:pr-12 sm:pt-5",
      className,
    )}
    {...props}
  />
);
DialogHeader.displayName = "DialogHeader";

const DialogFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "sticky -bottom-4 z-10 -mx-4 -mb-4 flex flex-row flex-wrap justify-end gap-2 border-t border-border bg-background px-4 py-3 sm:-bottom-6 sm:-mx-6 sm:-mb-6 sm:px-6",
      className,
    )}
    {...props}
  />
);
DialogFooter.displayName = "DialogFooter";

const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn("text-lg font-semibold leading-none tracking-tight", className)}
    {...props}
  />
));
DialogTitle.displayName = DialogPrimitive.Title.displayName;

const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn("text-sm text-muted-foreground", className)}
    {...props}
  />
));
DialogDescription.displayName = DialogPrimitive.Description.displayName;

export {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogTrigger,
  DialogClose,
  DialogContent,
  DialogFullScreen,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
};
