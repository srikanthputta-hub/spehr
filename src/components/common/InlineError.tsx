import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";

/** A read that failed, said where the data would be, with a way to try again. */
export function InlineError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-300 bg-slate-50 px-4 py-2.5 text-sm text-slate-800"
    >
      <span className="min-w-0 break-words">{message}</span>
      {onRetry && (
        <Button size="sm" variant="outline" onClick={onRetry}>
          <RefreshCw className="h-3.5 w-3.5" /> Retry
        </Button>
      )}
    </div>
  );
}
