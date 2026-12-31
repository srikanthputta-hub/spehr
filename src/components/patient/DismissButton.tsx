import { X } from "lucide-react";

/** Closes one of the notices above the chart. */
export function DismissButton({
  onClick,
  label = "Dismiss",
}: {
  onClick: () => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="-my-0.5 -mr-1 grid h-6 w-6 shrink-0 place-items-center rounded-md text-foreground/70 hover:bg-black/5 hover:text-foreground"
    >
      <X className="h-4 w-4" />
    </button>
  );
}
