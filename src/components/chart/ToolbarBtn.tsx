import { cn } from "@/lib/utils";

export function ToolbarBtn({
  label,
  icon,
  active,
  badge,
  side = "left",
  wideOnly,
  ...props
}: {
  label: string;
  icon: React.ReactNode;
  active?: boolean;
  badge?: number;
  side?: "left" | "right";
  /** Left out of the toolbar on a phone; the same action is in the Menu. */
  wideOnly?: boolean;
} & React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      title={label}
      {...props}
      className={cn(
        "relative min-w-0 flex-1 flex-col items-center justify-center px-0.5 py-1.5 transition hover:bg-white/10 md:min-w-[60px] md:flex-none md:px-2 xl:min-w-[72px]",
        wideOnly ? "hidden md:flex" : "flex",
        side === "right" ? "border-l border-white/10" : "border-r border-white/10",
        active && "bg-white/15",
      )}
    >
      {icon}
      <span className="mt-0.5 whitespace-nowrap text-[11px] md:tracking-wide">{label}</span>
      {badge && badge > 0 ? (
        <span className="absolute right-1 top-1 grid h-4 min-w-4 place-items-center rounded-full bg-sky-300 px-1 text-[11px] font-bold text-foreground">
          {badge}
        </span>
      ) : null}
    </button>
  );
}
