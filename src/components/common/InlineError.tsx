import { CircleAlert, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";

/** A read that failed, said where the data would be, with a way to try again. */
export function InlineError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-md border border-slate-300 bg-slate-50 px-3 py-2 text-[max(0.8125rem,11px)] text-slate-800"
    >
      <span className="flex min-w-0 flex-1 basis-56 items-start gap-2">
        <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" aria-hidden />
        <span className="min-w-0 break-words">{message}</span>
      </span>
      {onRetry && (
        <Button size="sm" variant="outline" className="max-md:h-10" onClick={onRetry}>
          <RefreshCw className="h-3.5 w-3.5" /> Retry
        </Button>
      )}
    </div>
  );
}
