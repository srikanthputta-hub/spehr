import { memo, useEffect, useState } from "react";
import { formatDate, formatTime } from "@/lib/format";

type Props = {
  className?: string;
  dateClassName?: string;
  showDate?: boolean;
  intervalMs?: number;
};

/**
 * Isolated 1-second clock so ticking "now" does NOT re-render the
 * enclosing dashboard tree (patient tables, bed boards, etc.).
 */
function LiveClockImpl({ className, dateClassName, showDate = true, intervalMs = 1000 }: Props) {
  // Empty until mounted: the server's second is never the browser's.
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const id = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);

  const clock = formatTime(now, { seconds: true, empty: "--:--:--" });
  const dateStr = formatDate(now, { empty: "\u00a0" });

  if (!showDate) return <span className={className}>{clock}</span>;
  return (
    <>
      <div className={className}>{clock}</div>
      <div className={dateClassName}>{dateStr}</div>
    </>
  );
}

export const LiveClock = memo(LiveClockImpl);
export default LiveClock;
