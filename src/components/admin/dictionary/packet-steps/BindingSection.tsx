import { useEffect, useState } from "react";
import {
  STATUS_LABELS,
  listBindableDependencies,
  packetLinkBinding,
  type BindableDependency,
} from "@/lib/vsac-packets";
import { btnNeutral, btnPrimary, inputCls } from "../packet-ui";
import { Field, SubSection, type SectionProps } from "./step-ui";

export function BindingSection({ packet, actor, busy, run }: SectionProps) {
  const [deps, setDeps] = useState<BindableDependency[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [noConsumer, setNoConsumer] = useState("no consumer: ");

  const relevant = packet.status === "imported" || packet.status === "bound";
  useEffect(() => {
    if (!relevant) return;
    let cancelled = false;
    setLoadError(null);
    listBindableDependencies(packet)
      .then((d) => {
        if (!cancelled) setDeps(d);
      })
      .catch((e: unknown) => {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [relevant, packet.id, packet.updated_at]);

  const editable = packet.status === "imported";
  const reason = editable
    ? null
    : packet.status === "bound"
      ? "This packet is already Bound."
      : `Binding is available once the packet is Imported (it is ${STATUS_LABELS[packet.status]}).`;
  const noConsumerOk = /^\s*no consumer:\s*\S+/i.test(noConsumer);
  const key = "link-binding";

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <SubSection
      id="binding"
      title="5. Bind it to the consumer that was waiting"
      intro="Pick the dependency rows that should now use this value set, or record that nothing consumes it. The binding is written by the database function, not by this page. Afterwards, use “Mark Bound” in section 2."
    >
      {reason && (
        <p className="text-xs text-ink-2" data-testid="binding-hint">
          {reason}
        </p>
      )}
      {relevant && loadError && (
        <p role="alert" className="text-sm text-critical">
          Could not load dependencies: {loadError}
        </p>
      )}
      {relevant && !loadError && deps === null && (
        <p role="status" className="text-sm text-ink-3">
          Loading dependencies…
        </p>
      )}
      {relevant && deps && (
        <>
          {packet.consumer_ref.dependency_names &&
            packet.consumer_ref.dependency_names.length > 0 && (
              <p className="text-xs text-ink-2">
                This packet names:{" "}
                <span className="break-words">
                  {packet.consumer_ref.dependency_names.join("; ")}
                </span>
              </p>
            )}
          {deps.length === 0 ? (
            <p className="text-sm text-ink-3" data-testid="binding-none">
              No dependency rows to choose from.
            </p>
          ) : (
            <fieldset className="space-y-1" disabled={!editable} data-testid="binding-list">
              <legend className="text-xs font-semibold text-ink-2">Dependencies</legend>
              {deps.map((d) => {
                const already = packet.bound_dependency_ids.includes(d.id);
                const pointsHere =
                  !!packet.custom_value_set_id && d.value_set_id === packet.custom_value_set_id;
                return (
                  <label
                    key={d.id}
                    data-testid={`dep-${d.id}`}
                    className="flex items-start gap-2 border-b border-line px-2 py-1 last:border-b-0 text-sm"
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={selected.has(d.id) || already}
                      disabled={!editable || already}
                      onChange={() => toggle(d.id)}
                    />
                    <span className="break-words">
                      <strong>{d.consumer}</strong> / {d.purpose}
                      {d.lookup_mode ? ` (${d.lookup_mode})` : ""}: needs “{d.value_set_name}”
                      {d.named_by_packet ? " (named by this packet)" : ""}
                      <span className="block text-xs text-ink-2">
                        {already
                          ? pointsHere
                            ? "Bound by this packet. Its value set is this import."
                            : "Bound by this packet, but the dependency does not point at this import yet. Check with the engineer."
                          : d.value_set_id
                            ? `Currently points at value set ${d.value_set_id}.`
                            : "Not bound to any value set."}
                      </span>
                    </span>
                  </label>
                );
              })}
            </fieldset>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={btnPrimary}
              disabled={!editable || selected.size === 0 || busy !== null}
              onClick={() =>
                void run(
                  key,
                  () =>
                    packetLinkBinding({
                      packetId: packet.id,
                      dependencyIds: [...selected],
                      actor,
                    }),
                  `Bound ${selected.size} dependenc${selected.size === 1 ? "y" : "ies"}.`,
                ).then((ok) => {
                  if (ok) setSelected(new Set());
                })
              }
            >
              {busy === key ? "Saving…" : "Bind selected dependencies"}
            </button>
            <span className="text-xs text-ink-2">
              {selected.size === 0 ? "Tick at least one dependency." : `${selected.size} selected.`}
            </span>
          </div>
          <div className="space-y-1 border-t border-line pt-2">
            <Field label='Or record that nothing consumes it (must start with "no consumer:")'>
              {(id) => (
                <input
                  id={id}
                  type="text"
                  className={inputCls}
                  value={noConsumer}
                  onChange={(e) => setNoConsumer(e.target.value)}
                  disabled={!editable}
                />
              )}
            </Field>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={btnNeutral}
                disabled={!editable || !noConsumerOk || busy !== null}
                onClick={() =>
                  void run(
                    "no-consumer",
                    () =>
                      packetLinkBinding({
                        packetId: packet.id,
                        dependencyIds: [],
                        actor,
                        note: noConsumer.trim(),
                      }),
                    "Recorded: no consumer.",
                  )
                }
              >
                Record “no consumer” note
              </button>
              <span className="text-xs text-ink-2" data-testid="no-consumer-hint">
                {noConsumerOk
                  ? "Ready."
                  : 'Write the reason after "no consumer:", for example "no consumer: lab set with no rule yet".'}
              </span>
            </div>
          </div>
        </>
      )}
    </SubSection>
  );
}
