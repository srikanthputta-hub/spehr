import type { FormEventHandler, ReactNode } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

const SIZES = {
  sm: "max-w-sm",
  md: "max-w-md",
  lg: "max-w-lg",
  xl: "max-w-xl",
  "4xl": "max-w-4xl",
  "6xl": "max-w-6xl",
} as const;

/**
 * A titled dialog for a screen that mounts it only while it is open. Everything structural (pinned header and footer,
 * scrolling body, focus trap, Escape) comes from ui/dialog; this only saves each caller from repeating the layout.
 */
export function ModalDialog({
  title,
  description,
  icon,
  onClose,
  onSubmit,
  footer,
  size = "md",
  bodyClassName,
  children,
}: {
  title: ReactNode;
  /** One line under the title. */
  description?: ReactNode;
  icon?: ReactNode;
  onClose: () => void;
  /** When given, body and footer are a form, so a submit button in the footer works. */
  onSubmit?: FormEventHandler<HTMLFormElement>;
  footer?: ReactNode;
  size?: keyof typeof SIZES;
  bodyClassName?: string;
  children: ReactNode;
}) {
  const content = (
    <>
      <div className={cn("min-w-0", bodyClassName)}>{children}</div>
      {footer && <DialogFooter>{footer}</DialogFooter>}
    </>
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className={SIZES[size]}
        {...(description ? {} : { "aria-describedby": undefined })}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base leading-snug">
            {icon}
            {title}
          </DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {onSubmit ? (
          <form onSubmit={onSubmit} className="flex flex-col gap-4">
            {content}
          </form>
        ) : (
          content
        )}
      </DialogContent>
    </Dialog>
  );
}
