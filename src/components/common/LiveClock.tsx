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
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);

  const clock = formatTime(now, { seconds: true });
  const dateStr = formatDate(now);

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
