import { useState } from "react";
import { Info } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger, TooltipProvider } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export function InfoHint({ text, className }: { text: string; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label="More info"
            data-hit-area=""
            // A tooltip opens on hover and closes on a click; a finger has only the click, so here a click opens it.
            onClick={(e) => {
              e.preventDefault();
              setOpen(true);
            }}
            className={cn(
              "inline-flex min-h-6 min-w-6 shrink-0 cursor-help items-center justify-center rounded-full bg-sky-50 align-middle text-sky-600 transition-colors hover:bg-sky-100 hover:text-sky-700",
              className,
            )}
          >
            <Info className="h-4 w-4 shrink-0" strokeWidth={2} />
          </button>
        </TooltipTrigger>
        {/* Above the button and never past the window's edge: at the side there is no room for it on a phone. */}
        <TooltipContent
          side="top"
          collisionPadding={8}
          className="max-w-xs whitespace-normal text-left text-xs font-normal normal-case leading-relaxed tracking-normal"
        >
          {text}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
