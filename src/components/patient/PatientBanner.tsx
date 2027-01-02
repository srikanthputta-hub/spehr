import type { ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { MapPin } from "lucide-react";
import { AllergyLine } from "@/components/patient/AllergyLine";
import { criticalText, warningText } from "@/components/chart/styles";
import { formatDate } from "@/lib/format";
import { useAllergyStatus } from "@/hooks/useAllergyStatus";
import { codeStatus } from "@/lib/code-status";
import { bannerAgeSex } from "@/lib/patient-banner";
import { cn } from "@/lib/utils";

export interface PatientBannerProps {
  name: string;
  mrn: string;
  age: number | null;
  gender: string | null;
  dob: string | null;
  allergies: string | null;
  environmentalAllergies?: string | null;
  codeStatus: string | null;
  room: string | null;
  department?: string | null;
  facility?: string | null;
  complaint?: string | null;
}

function Item({
  label,
  children,
  className,
  clip = true,
}: {
  label: string;
  children: ReactNode;
  className?: string;
  /** Cut what does not fit. Off when the content sees to that itself. */
  clip?: boolean;
}) {
  return (
    <div className={cn("min-w-0 leading-tight", className)}>
      <dt className="whitespace-nowrap text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
        {label}
      </dt>
      <dd
        className={cn(
          "h-5 text-[max(0.8125rem,11px)] font-medium leading-5 text-foreground",
          clip ? "truncate" : "print:h-auto",
        )}
      >
        {children}
      </dd>
    </div>
  );
}

/**
 * Who this chart belongs to and what must never be missed about them. Shown at every width and on paper: two compact
 * lines below 768 px, a labelled strip above. Red marks recorded allergies and a limited or unclear code status only.
 */
export function PatientBanner(p: PatientBannerProps) {
  const allergy = useAllergyStatus({
    mrn: p.mrn,
    allergies: p.allergies,
    environmental_allergies: p.environmentalAllergies,
  });
  // useAllergyStatus says "Checking…" only when the patient record holds no allergy; here an unfinished list says so too.
  const read = useQueryClient().getQueryState(["charted-allergies", p.mrn]);
  const charted =
    read?.data !== undefined ? "read" : read?.status === "error" ? "failed" : "loading";
  const code = codeStatus(p.codeStatus);
  const ageSex = bannerAgeSex(p.age, p.gender);
  const allergyTone =
    allergy.state === "recorded"
      ? criticalText
      : allergy.state === "unknown"
        ? warningText
        : "text-foreground";
  const codeTone = code.alert
    ? criticalText
    : code.state === "missing"
      ? warningText
      : "text-foreground";
  const room = p.room?.trim() || "No bed";

  return (
    <section
      aria-label="Patient banner"
      data-testid="patient-banner"
      className="border-b-2 border-primary bg-card text-foreground shadow-sm"
    >
      <div className="px-3 py-1.5 md:hidden print:hidden">
        <div className="flex items-baseline gap-2">
          <h1 className="min-w-0 truncate text-[0.9375rem] font-bold">
            <span className="sr-only">Patient chart: </span>
            {p.name}
          </h1>
          <span className="shrink-0 text-[max(0.8125rem,11px)] font-semibold">{ageSex}</span>
          <span className="ml-auto shrink-0 font-mono text-[max(0.75rem,11px)]">{p.mrn}</span>
        </div>
        {/* Allergies that do not fit beside the code status and the room get a line of their own. */}
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[max(0.75rem,11px)]">
          <div className="min-w-0 flex-auto">
            <span className="sr-only">Allergies: </span>
            {allergy.state === "recorded" ? (
              <AllergyLine
                items={allergy.items}
                charted={charted}
                className={allergyTone}
                iconClassName="h-3 w-3"
              />
            ) : (
              <span className={cn("block truncate", allergyTone)} title={allergy.text}>
                {allergy.state === "unknown" && "Allergies: "}
                {allergy.text}
              </span>
            )}
          </div>
          <span className={cn("shrink-0", codeTone)}>
            <span className="sr-only">Code status: </span>
            {code.state === "missing" ? "Code status not recorded" : code.text}
          </span>
          <span className="shrink-0 font-semibold">
            <MapPin
              className="mr-0.5 inline h-3 w-3 align-[-1px] text-muted-foreground"
              aria-hidden
            />
            <span className="sr-only">Location: </span>
            {room}
          </span>
        </div>
      </div>

      <div className="hidden items-center gap-x-5 px-4 py-2 md:flex print:flex">
        <div className="min-w-0 max-w-[260px] shrink-0 leading-tight lg:max-w-[320px]">
          <h1 className="truncate text-lg font-bold" title={p.name}>
            <span className="sr-only">Patient chart: </span>
            {p.name}
          </h1>
          <div className="truncate text-[max(0.75rem,11px)] text-muted-foreground">
            <span className="font-semibold text-foreground">{ageSex}</span> · DOB{" "}
            {formatDate(p.dob)}
          </div>
        </div>
        <dl className="flex min-w-0 flex-1 items-center gap-x-5">
          <Item label="MRN" className="shrink-0">
            <span className="font-mono">{p.mrn}</span>
          </Item>
          <Item
            label="Allergies"
            className="max-w-[300px] 2xl:max-w-[520px]"
            clip={allergy.state !== "recorded"}
          >
            {allergy.state === "recorded" ? (
              <AllergyLine
                items={allergy.items}
                charted={charted}
                className={allergyTone}
                iconClassName="h-3.5 w-3.5"
              />
            ) : (
              <span className={allergyTone} title={allergy.text}>
                {allergy.text}
              </span>
            )}
          </Item>
          <Item label="Code status" className="shrink-0">
            <span className={codeTone}>{code.text}</span>
          </Item>
          <Item label="Location" className="shrink-0">
            {room}
            {p.department && (
              <span className="hidden font-normal text-muted-foreground xl:inline">
                {" "}
                · {p.department}
              </span>
            )}
          </Item>
          {p.facility && (
            <Item label="Facility" className="hidden lg:block">
              {p.facility}
            </Item>
          )}
          {p.complaint && (
            <Item label="Chief complaint" className="hidden flex-1 xl:block">
              <span title={p.complaint}>{p.complaint}</span>
            </Item>
          )}
        </dl>
      </div>
    </section>
  );
}
