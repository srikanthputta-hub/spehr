import { useEffect, useMemo, useRef } from "react";
import { appointmentStatusLabel } from "@/lib/appointment-booking";
import { SLOT_MINUTES, dayHours, minuteOfDay, placeDay, slotTime } from "@/lib/day-grid";
import { formatDateTime } from "@/lib/format";
import { physiciansFor } from "@/lib/medical-staff";
import { listNameOf } from "@/lib/patient-name";
import { cn } from "@/lib/utils";
import { CLOSED_STATUSES, isRequest, type Appointment } from "./appointments";

const SLOT_PX = 20;
const UNASSIGNED = "Not assigned";
const px = (minutes: number) => (minutes / SLOT_MINUTES) * SLOT_PX;
const clock = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

/**
 * One day as a clinic keeps it: a column for each provider, a row for each quarter hour. A click on an appointment opens
 * it; a click on a free slot books that time with that provider, which the Book appointment button also does.
 */
export function DayGrid({
  day,
  facility,
  appointments,
  now,
  selectedId,
  onOpen,
  onBook,
}: {
  /** "2026-12-21". */
  day: string;
  facility: string;
  appointments: Appointment[];
  now: number;
  selectedId: string | null;
  onOpen: (id: string) => void;
  onBook: (startIso: string, provider: string) => void;
}) {
  // A cancelled visit takes no time; it stays in the list.
  const shown = useMemo(() => appointments.filter((a) => a.status !== "cancelled"), [appointments]);
  const { from, to } = dayHours(shown, day);
  const columns = useMemo(() => {
    const byProvider = new Map<string, Appointment[]>();
    for (const a of shown) {
      const name = a.practitioner_name || UNASSIGNED;
      byProvider.set(name, [...(byProvider.get(name) ?? []), a]);
    }
    const own = physiciansFor(facility).filter((p) => p.facility === facility);
    const specialty = new Map(physiciansFor(facility).map((p) => [p.name, p.specialty]));
    // The providers who have visits that day come first, then the others of the facility, who are free.
    const booked = [...byProvider.keys()].sort(
      (a, b) => Number(a === UNASSIGNED) - Number(b === UNASSIGNED) || a.localeCompare(b),
    );
    const free = own.map((p) => p.name).filter((n) => !byProvider.has(n));
    return [...booked, ...free].map((name) => ({
      name,
      specialty: specialty.get(name) ?? "",
      placed: placeDay(byProvider.get(name) ?? [], day),
    }));
  }, [shown, facility, day]);

  // Opens at the first visit, or at the present time today.
  const boxRef = useRef<HTMLDivElement>(null);
  const first = shown.length ? Math.min(...shown.map((a) => minuteOfDay(a.start_time, day))) : from;
  useEffect(() => {
    if (boxRef.current) boxRef.current.scrollTop = Math.max(0, px(first - from) - SLOT_PX);
    // Only for another day: a new booking must not move the grid under the hand.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day]);

  const hours = Array.from({ length: (to - from) / 60 }, (_, i) => from + i * 60);
  const height = px(to - from);
  const nowMinute = (now - Date.parse(`${day}T00:00:00.000Z`)) / 60_000;

  return (
    <div
      ref={boxRef}
      role="region"
      aria-label="Day schedule, scrolls"
      tabIndex={0}
      className="max-h-[max(24rem,calc(100dvh-14rem))] overflow-auto bg-surface"
    >
      <div className="flex w-max min-w-full">
        <div className="sticky left-0 z-20 w-12 shrink-0 border-r border-line-strong bg-surface">
          <div className="sticky top-0 z-10 h-10 border-b border-line-strong bg-surface-3" />
          <div className="relative" style={{ height }}>
            {hours.map((h) => (
              <span
                key={h}
                className="absolute right-1.5 text-xs tabular-nums text-ink-2"
                style={{ top: px(h - from) + 1 }}
              >
                {clock(h)}
              </span>
            ))}
          </div>
        </div>
        {columns.map((c) => (
          <section
            key={c.name}
            aria-label={c.name}
            className="min-w-40 flex-1 border-r border-line last:border-r-0"
          >
            <header className="sticky top-0 z-10 h-10 border-b border-line-strong bg-surface-3 px-2 py-1">
              <p className="truncate text-xs font-semibold text-ink" title={c.name}>
                {c.name}
              </p>
              <p className="truncate text-2xs text-ink-2">
                {[c.placed.length ? `${c.placed.length} booked` : "", c.specialty]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </header>
            <div
              className="relative cursor-cell"
              style={{ height }}
              title="Click a free time to book it"
              onClick={(e) => {
                if (e.target !== e.currentTarget) return;
                const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
                const slot = Math.floor(y / SLOT_PX) * SLOT_MINUTES;
                onBook(slotTime(day, from + slot), c.name === UNASSIGNED ? "" : c.name);
              }}
            >
              {hours.map((h) => (
                <span
                  key={h}
                  aria-hidden
                  className="pointer-events-none absolute inset-x-0 border-b border-line-strong"
                  style={{ top: px(h - from), height: px(60) }}
                >
                  <span className="absolute inset-x-0 top-1/2 border-t border-line" />
                </span>
              ))}
              {nowMinute >= from && nowMinute <= to && (
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-x-0 z-[1] border-t-2 border-teal"
                  style={{ top: px(nowMinute - from) }}
                />
              )}
              {c.placed.map((p) => {
                const a = p.item;
                const name = listNameOf(a.patient_name);
                const status = appointmentStatusLabel(a.status);
                const at = clock(p.start);
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => onOpen(a.id)}
                    aria-pressed={selectedId === a.id}
                    title={`${formatDateTime(a.start_time)}, ${name}, ${a.service_type ?? "Visit not recorded"}, ${status}`}
                    className={cn(
                      "absolute flex cursor-pointer flex-col justify-start overflow-hidden border border-l-[3px] px-1 text-left text-xs leading-[18px]",
                      isRequest(a.status)
                        ? "border-warning-line border-l-warning bg-warning-soft text-ink"
                        : CLOSED_STATUSES.includes(a.status)
                          ? "border-line-strong border-l-line-strong bg-surface-3 text-ink-2"
                          : "border-line-strong border-l-teal bg-teal-soft text-ink",
                      selectedId === a.id && "outline outline-2 outline-teal",
                    )}
                    style={{
                      top: px(p.start - from),
                      height: px(p.end - p.start) - 1,
                      left: `calc(${(p.lane / p.lanes) * 100}% + 1px)`,
                      width: `calc(${100 / p.lanes}% - 3px)`,
                    }}
                  >
                    <span className="w-full truncate">
                      {/* The place in the grid gives the time; half a column has room for the name only. */}
                      <span className={p.lanes > 1 ? "sr-only" : "tabular-nums"}>{at}</span>{" "}
                      <span className="font-semibold">{name}</span>
                    </span>
                    <span className="w-full truncate text-ink-2">
                      {status}, {a.service_type ?? "visit not recorded"}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
