import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Activity, ArrowRight, ArrowLeft, Stethoscope } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { FACILITIES, useFacility, STAFF_BY_FACILITY, type Facility } from "@/lib/facility-context";
import spehrLogo from "@/assets/spehr-logo.webp";
import { facilityOptionLabel, facilitySpecialty } from "@/lib/facility-specialties";
import { pageTitle } from "@/lib/page-title";
import { closeAllCharts } from "@/components/shell/open-charts";
import { moduleSearch } from "@/components/shell/nav-config";
import { SIGN_INS, signInOf, type SignIn, type SignInId } from "@/components/shell/sign-in";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: pageTitle("Network Hub") },
      {
        name: "description",
        content:
          "S Group Private Network hub. Enter the Clinical workspace to access the live network.",
      },
    ],
  }),
  component: LoginScreen,
});

/** The administrator belongs to no facility, so neither staff nor facility is asked for. */
const roleLabel = (s: SignIn) =>
  s.id === "EHR" ? "Command Center · System Administration" : s.label;

function LoginScreen() {
  const navigate = useNavigate();
  const [view, setView] = useState<"hub" | "clinical">("hub");
  const [role, setRole] = useState<SignInId | "">("");
  const { facility, setFacility, setActiveRole } = useFacility();
  const activeStaff =
    role && role !== "EHR" ? STAFF_BY_FACILITY[facility][signInOf(role).staff] : null;

  const handleLaunch = () => {
    if (!role) return;
    const signIn = signInOf(role);
    closeAllCharts();
    if (role !== "EHR") setActiveRole(signIn.staff);
    else
      try {
        window.localStorage.setItem("spehr.activeRole", role);
      } catch {
        /* storage blocked: the page's own role is used */
      }
    void navigate({ to: signIn.home.to, search: moduleSearch(signIn.home) } as never);
  };

  return (
    <main className="login-page on-dark min-h-[calc(100vh-var(--sim-strip-h))] bg-[#05080f] text-slate-100 relative overflow-hidden">
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            "radial-gradient(60% 50% at 20% 0%, rgba(45,138,158,0.18), transparent 60%), radial-gradient(50% 40% at 100% 100%, rgba(79,70,229,0.15), transparent 60%)",
        }}
      />
      <div
        className="absolute inset-0 opacity-[0.06] pointer-events-none"
        style={{
          backgroundImage:
            "linear-gradient(to right, #7dd3fc 1px, transparent 1px), linear-gradient(to bottom, #7dd3fc 1px, transparent 1px)",
          backgroundSize: "48px 48px",
        }}
      />

      <header className="relative flex items-center justify-between px-6 sm:px-10 py-5 border-b border-white/5">
        <div className="flex items-center gap-3">
          <img src={spehrLogo} alt="S Group Private Network" className="h-10 w-auto" />
          <div className="leading-tight">
            <div className="text-[10px] [letter-spacing:0.28em] [text-transform:uppercase] text-slate-400">
              S Group
            </div>
            <div className="text-[0.875rem] font-semibold">Private Network</div>
          </div>
        </div>
      </header>

      <section
        className={`relative px-6 sm:px-10 py-10 mx-auto ${view === "hub" ? "max-w-lg" : "max-w-md"}`}
      >
        {view === "hub" && (
          <div className="text-center">
            <div className="flex justify-center mb-8">
              <img
                src={spehrLogo}
                alt="S Group Private Network"
                className="h-40 w-auto scale-125"
              />
            </div>
            <h1 className="text-[1.875rem] font-bold tracking-tight">S.P.E.H.R</h1>
            <p className="mt-2 text-[0.875rem] text-slate-400">
              Simulated Patient Electronic Health Records
            </p>

            <div className="mt-8 space-y-3">
              <button
                type="button"
                onClick={() => setView("clinical")}
                className="w-full flex items-center gap-3 rounded-[14px] border border-white/10 bg-gradient-to-b from-white/[0.05] to-white/[0.015] px-5 py-4 text-left shadow-lg shadow-black/30 hover:border-[#5cbdb9]/40 hover:bg-white/[0.06] transition cursor-pointer group"
              >
                <span className="flex h-10 w-10 items-center justify-center rounded-[10px] bg-teal/15 text-[#5cbdb9]">
                  <Stethoscope className="h-5 w-5" />
                </span>
                <span className="flex-1">
                  <span className="block text-[0.875rem] font-semibold">Clinical Workspace</span>
                  <span className="block text-[11px] text-slate-400">
                    Role Gateway · Admissions, Nursing, Physician, Pharmacy…
                  </span>
                </span>
                <ArrowRight className="h-4 w-4 text-slate-500 group-hover:text-[#5cbdb9] transition" />
              </button>
            </div>

            <p className="mt-8 text-[11px] text-slate-600 text-center max-w-sm mx-auto">
              Disclaimer: All patient data displayed in this system is 100% fabricated for
              simulation purposes and contains no real Protected Health Information (PHI).
            </p>
          </div>
        )}

        {view === "clinical" && (
          <div className="rounded-[16px] border border-white/10 bg-gradient-to-b from-white/[0.05] to-white/[0.015] p-8 shadow-2xl shadow-black/40 backdrop-blur-sm">
            <button
              type="button"
              onClick={() => setView("hub")}
              className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 hover:text-[#5cbdb9] transition cursor-pointer mb-4"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Back
            </button>

            <div className="mt-7 space-y-2">
              <label className="block text-[11px] [letter-spacing:0.18em] [text-transform:uppercase] text-slate-400">
                Select Demo Role to Enter System
              </label>
              <Select value={role} onValueChange={(v) => setRole(v as SignInId)}>
                <SelectTrigger className="rounded-[8px] text-[0.875rem] h-11 bg-[#0a1220] border-white/10 text-slate-100 hover:border-[#5cbdb9]/40 focus:ring-[#5cbdb9]/60">
                  <SelectValue placeholder="Choose a clinical role…" />
                </SelectTrigger>
                <SelectContent className="login-page rounded-[8px] bg-[#0a1220] border-white/10 text-slate-100">
                  {SIGN_INS.map((r) => (
                    <SelectItem
                      key={r.id}
                      value={r.id}
                      className="py-1.5 text-[0.875rem] focus:bg-teal/20 focus:text-slate-50"
                    >
                      <span className="font-medium">{roleLabel(r)}</span>
                      <span className="ml-2 text-[11px] text-[#5cbdb9]">{r.id}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {activeStaff && (
              <div className="mt-4 rounded-[10px] border border-[#5cbdb9]/25 bg-[#0a1220]/70 p-3 space-y-2">
                <label className="block text-[10px] [letter-spacing:0.18em] [text-transform:uppercase] text-slate-400">
                  Facility Network · Auto-binds {activeStaff.roleLabel} Identity
                </label>
                <select
                  value={facility}
                  onChange={(e) => setFacility(e.target.value as Facility)}
                  className="w-full h-10 rounded-[8px] bg-[#0a1220] border border-white/10 text-slate-100 text-[0.875rem] px-2 outline-none hover:border-[#5cbdb9]/40 focus:border-[#5cbdb9]/60 cursor-pointer"
                >
                  {FACILITIES.map((f) => (
                    <option key={f} value={f} className="text-slate-900">
                      {facilityOptionLabel(f)}
                    </option>
                  ))}
                </select>
                {facilitySpecialty(facility) && (
                  <p className="text-[11px] text-slate-400" data-testid="facility-specialty">
                    {facilitySpecialty(facility)!.label}: this facility mainly admits{" "}
                    {Math.round(facilitySpecialty(facility)!.ownShare * 100)}% of its own specialty,
                    the rest general cases.
                  </p>
                )}
                <div className="flex items-center justify-between gap-2 pt-1 text-[11px]">
                  <span className="text-slate-400">Signing in as</span>
                  <span className="font-medium text-[#5cbdb9]">
                    {activeStaff.name} · {activeStaff.ward}
                  </span>
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={handleLaunch}
              disabled={!role}
              className="mt-5 w-full inline-flex items-center justify-center gap-2 h-11 rounded-[8px] bg-teal-fill text-white font-semibold text-[0.875rem] shadow-lg shadow-teal/20 hover:bg-teal-fill/90 transition disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5cbdb9]/60"
            >
              Launch Clinical Workspace
              <ArrowRight className="h-4 w-4" />
            </button>

            <p className="mt-4 text-center text-[11px] text-slate-500">No password required</p>
          </div>
        )}
      </section>
    </main>
  );
}
