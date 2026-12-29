import { cn } from "@/lib/utils";

const TOTAL_MS = 45_000;

/**
 * When the simulation decides an alert nobody reviewed: "Automatic decision in 0:32". An alert that is not on the
 * 45-second clock, such as one that waits for a head CT, waits for a person.
 */
export function SlaCountdown({
  autoResolveAt,
  createdAt,
  nowTs,
  compact = false,
}: {
  autoResolveAt: string | null;
  createdAt: string;
  nowTs: number;
  /** Only the time, for a table cell under its own heading. */
  compact?: boolean;
}) {
  const end = autoResolveAt ? Date.parse(autoResolveAt) : Date.parse(createdAt) + TOTAL_MS;
  const left = Math.max(0, end - nowTs);
  if (left > 5 * TOTAL_MS)
    return <span className="whitespace-nowrap text-xs text-ink-2">Waits for review</span>;
  const seconds = Math.ceil(left / 1000);
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return (
    <span
      className={cn(
        "whitespace-nowrap text-xs tabular-nums",
        left <= 15_000 ? "font-semibold text-warning" : "text-ink-2",
      )}
      title="The simulation decides an alert that nobody reviewed in 45 seconds"
    >
      {compact ? `Decides in ${time}` : `Automatic decision in ${time}`}
    </span>
  );
}
