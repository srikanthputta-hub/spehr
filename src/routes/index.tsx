import { useEffect, useState, type FormEvent } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import seal from "@/assets/spehr-seal.webp";
import {
  SIGN_INS,
  signInFromStored,
  signInOf,
  type SignIn,
  type SignInId,
} from "@/components/shell/sign-in";
import { closeAllCharts } from "@/components/shell/open-charts";
import { moduleSearch } from "@/components/shell/nav-config";
import { Button } from "@/components/ui/button";
import { FACILITIES, STAFF_BY_FACILITY, useFacility, type Facility } from "@/lib/facility-context";
import { facilityOptionLabel } from "@/lib/facility-specialties";
import { pageTitle } from "@/lib/page-title";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: pageTitle("Log in") },
      {
        name: "description",
        content:
          "SPEHR, a simulated patient electronic health record. Every patient, result and staff member is invented.",
      },
    ],
  }),
  component: LoginScreen,
});

const ROLE_KEY = "spehr.activeRole";

/** Where this person works. The system administrator belongs to no ward. */
const department = (s: SignIn, facility: Facility) =>
  s.id === "EHR" ? "System administration" : STAFF_BY_FACILITY[facility][s.staff].ward;

const TH = "h-7 px-3 text-left text-xs font-semibold text-ink-2";

/** Facility, department and role on one screen. There is no password: a box for one would invite a real one. */
function LoginScreen() {
  const navigate = useNavigate();
  const { facility, setFacility, setActiveRole } = useFacility();
  const [chosen, setChosen] = useState<SignInId | null>(null);

  // The last role used in this browser is ready to log in again.
  useEffect(() => {
    try {
      setChosen((now) => now ?? signInFromStored(window.localStorage.getItem(ROLE_KEY)));
    } catch {
      /* storage blocked: nothing is chosen yet */
    }
  }, []);

  const logIn = (id: SignInId) => {
    const signIn = signInOf(id);
    closeAllCharts();
    if (id !== "EHR") setActiveRole(signIn.staff);
    else
      try {
        window.localStorage.setItem(ROLE_KEY, id);
      } catch {
        /* storage blocked: the page's own role is used */
      }
    void navigate({ to: signIn.home.to, search: moduleSearch(signIn.home) } as never);
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (chosen) logIn(chosen);
  };

  return (
    <main className="flex min-h-[calc(100vh-var(--sim-strip-h))] flex-col bg-background lg:flex-row">
      <section
        aria-label="S Group Private Network"
        className="brand-panel on-dark flex items-center gap-4 px-4 py-4 text-white sm:justify-center sm:py-6 lg:w-2/5 lg:flex-col lg:gap-6 lg:text-center"
      >
        <img
          src={seal}
          alt=""
          width={448}
          height={448}
          className="h-16 w-16 shrink-0 sm:h-24 sm:w-24 lg:h-56 lg:w-56"
        />
        <div>
          <p className="text-xl font-bold tracking-wide lg:text-3xl">S.P.E.H.R</p>
          <p className="text-sm opacity-90">Simulated Patient Electronic Health Record</p>
          <p className="mt-1 font-serif text-base italic text-[oklch(0.85_0.06_190)] lg:mt-3">
            Empowering your health
          </p>
        </div>
      </section>
      <div className="flex-1 sm:px-6 sm:py-10 lg:self-center">
        <form
          onSubmit={onSubmit}
          aria-labelledby="login-title"
          className="mx-auto max-w-[760px] border-line-strong bg-surface text-ink sm:rounded-md sm:border"
        >
          <header className="flex items-baseline gap-3 border-b border-line px-4 py-3">
            <h1 id="login-title" className="text-lg font-semibold leading-tight">
              Log in to SPEHR
            </h1>
            <p className="ml-auto text-right text-xs text-ink-2">S Group Private Network</p>
          </header>

          <div className="border-b border-line px-4 py-3">
            <label htmlFor="login-facility" className="block text-xs font-semibold text-ink-2">
              Facility
            </label>
            <select
              id="login-facility"
              value={facility}
              onChange={(e) => setFacility(e.target.value as Facility)}
              className="mt-1 h-8 w-full cursor-pointer rounded-md border border-input bg-surface px-2 text-sm"
            >
              {FACILITIES.map((f) => (
                <option key={f} value={f}>
                  {facilityOptionLabel(f)}
                </option>
              ))}
            </select>
          </div>

          <fieldset>
            <legend className="px-4 pb-1 pt-3 text-xs font-semibold text-ink-2">
              Department and role
            </legend>
            <table className="w-full border-t border-line text-sm">
              <thead className="bg-surface-3">
                <tr>
                  <th scope="col" className={cn(TH, "w-9 px-0")}>
                    <span className="sr-only">Choose</span>
                  </th>
                  <th scope="col" className={TH}>
                    Role
                  </th>
                  <th scope="col" className={cn(TH, "max-sm:hidden")}>
                    Department
                  </th>
                  <th scope="col" className={TH}>
                    Logs in as
                  </th>
                </tr>
              </thead>
              <tbody>
                {SIGN_INS.map((s) => (
                  <tr
                    key={s.id}
                    onClick={() => setChosen(s.id)}
                    onDoubleClick={() => logIn(s.id)}
                    className={cn(
                      "h-8 cursor-pointer border-t border-line hover:bg-teal-soft",
                      chosen === s.id && "bg-teal-soft",
                    )}
                  >
                    <td className="text-center">
                      <input
                        type="radio"
                        name="role"
                        id={`login-${s.id}`}
                        value={s.id}
                        checked={chosen === s.id}
                        onChange={() => setChosen(s.id)}
                        className="block mx-auto h-3.5 w-3.5 cursor-pointer accent-[var(--teal)]"
                      />
                    </td>
                    <td className="px-3 font-semibold">
                      <label htmlFor={`login-${s.id}`} className="cursor-pointer">
                        {s.label}
                      </label>
                    </td>
                    <td className="px-3 text-ink-2 max-sm:hidden">{department(s, facility)}</td>
                    <td className="px-3 text-ink-2">{STAFF_BY_FACILITY[facility][s.staff].name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </fieldset>

          <div className="flex items-center gap-3 border-t border-line px-4 py-3">
            <p className="text-sm text-ink-2">No password is needed.</p>
            <Button type="submit" disabled={!chosen} className="ml-auto min-w-24">
              Log in
            </Button>
          </div>
          <p className="border-t border-line bg-surface-2 px-4 py-2 text-xs text-ink-2">
            This is a simulation. Every patient, result and staff member here is invented. It is not
            for clinical use.
          </p>
        </form>
      </div>
    </main>
  );
}
