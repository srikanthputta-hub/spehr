import { cn } from "@/lib/utils";
import {
  FLAG_TEXT,
  VITAL_INFO,
  vitalFlag,
  vitalValue,
  type VitalKey,
  type VitalsReading,
} from "@/lib/vitals";

/** One vital sign: value, unit and an H / L / critical text flag. Shows "—" when there is no reading. */
export function VitalSign({
  reading,
  vital,
  unit = true,
  short = false,
  dark = false,
  className,
}: {
  reading: VitalsReading | null;
  vital: VitalKey;
  unit?: boolean;
  /** H or L only, for a narrow column. Bold red still marks a critical value, and a screen reader hears the word. */
  short?: boolean;
  dark?: boolean;
  className?: string;
}) {
  const info = VITAL_INFO[vital];
  if (!reading)
    return (
      <span className={cn("text-ink-3", className)} title="No reading yet">
        —
      </span>
    );
  const flag = vitalFlag(reading, vital);
  const text = flag ? FLAG_TEXT[flag] : "";
  const critical = flag?.startsWith("critical");
  return (
    <span
      className={cn(
        "tabular-nums",
        critical
          ? dark
            ? "font-extrabold text-red-300"
            : "font-extrabold text-critical"
          : text
            ? dark
              ? "font-bold text-amber-300"
              : "font-bold text-warning"
            : "",
        className,
      )}
      title={`${info.label}: reference ${info.range} ${info.unit}`}
      data-vital={vital}
      data-flag={flag ?? undefined}
    >
      {vitalValue(reading, vital)}
      {unit && <span className="text-[0.8em] font-normal"> {info.unit}</span>}
      {text && (
        <span className="text-[0.8em]">
          {" "}
          {short ? text[0] : text}
          {short && critical && <span className="sr-only"> critical</span>}
        </span>
      )}
    </span>
  );
}
