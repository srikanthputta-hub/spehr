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
  dark = false,
  className,
}: {
  reading: VitalsReading | null;
  vital: VitalKey;
  unit?: boolean;
  dark?: boolean;
  className?: string;
}) {
  const info = VITAL_INFO[vital];
  if (!reading)
    return (
      <span className={cn("font-mono text-slate-400", className)} title="No reading yet">
        —
      </span>
    );
  const flag = vitalFlag(reading, vital);
  const text = flag ? FLAG_TEXT[flag] : "";
  const critical = flag?.startsWith("critical");
  return (
    <span
      className={cn(
        "font-mono tabular-nums",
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
      {unit && <span className="text-[length:max(0.8em,10px)] font-normal"> {info.unit}</span>}
      {text && <span className="text-[length:max(0.8em,10px)]"> {text}</span>}
    </span>
  );
}
