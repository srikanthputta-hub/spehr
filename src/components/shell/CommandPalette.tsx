import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Building2, History, UserCog, UserRound, type LucideIcon } from "lucide-react";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { FACILITIES, useFacility } from "@/lib/facility-context";
import { formatDate } from "@/lib/format";
import { presentingComplaint } from "@/lib/clinical-scenarios";
import { MODULES, OFFICE_MODULE } from "./nav-config";
import { SIGN_INS } from "./sign-in";
import { hitName, pagesFirst, rankModules, rankPatients, scoreLabel } from "./palette-search";
import {
  MAX_RECENT_ACTIONS,
  recentActionsStore,
  recentPatientsStore,
  rememberAction,
} from "./recents";
import { useLocalStore } from "./local-store";
import { useShell } from "./shell-context";
import { usePatientSearch } from "./usePatientSearch";

interface PaletteCommand {
  id: string;
  label: string;
  icon: LucideIcon;
  keywords?: string;
  run: () => void;
}

/** Whether a key press belongs to something the person is typing in. */
function isTyping(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  return !!el?.closest?.("input, textarea, select, [contenteditable=''], [contenteditable='true']");
}

function usePaletteShortcuts(open: boolean, setOpen: (v: boolean) => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k";
      const slash = e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(e.target);
      if (!k && !slash) return;
      if (open) {
        if (k) {
          e.preventDefault();
          setOpen(false);
        }
        return;
      }
      // An order or a note in an open dialog must not be left by a shortcut.
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
      e.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);
}

export function CommandPalette() {
  const { paletteOpen, setPaletteOpen } = useShell();
  usePaletteShortcuts(paletteOpen, setPaletteOpen);
  return (
    <Dialog open={paletteOpen} onOpenChange={setPaletteOpen}>
      <DialogContent
        className="top-[calc(var(--sim-strip-h)+8vh)] max-w-2xl translate-y-0"
        bodyClassName="p-0 sm:p-0 gap-0 overflow-hidden"
      >
        <DialogTitle className="sr-only">Search patients and pages</DialogTitle>
        <DialogDescription className="sr-only">
          Type a name, MRN, date of birth, diagnosis or page. Use the arrow keys and Enter.
        </DialogDescription>
        <PaletteBody close={() => setPaletteOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

const Row = ({
  icon: Icon,
  children,
  aside,
}: {
  icon: LucideIcon;
  children: ReactNode;
  aside?: ReactNode;
}) => (
  <>
    <Icon className="text-muted-foreground" aria-hidden />
    <span className="min-w-0 flex-1">{children}</span>
    {aside && <span className="shrink-0 text-xs text-muted-foreground">{aside}</span>}
  </>
);

const ITEM =
  "cursor-pointer gap-3 px-2 py-2 data-[selected=true]:bg-teal-soft data-[selected=true]:text-foreground";

const Note = ({ children }: { children: ReactNode }) => (
  <p className="px-3 py-3 text-sm text-muted-foreground" role="status">
    {children}
  </p>
);

function PaletteBody({ close }: { close: () => void }) {
  const { own, active, openModule, openPatient, switchRole, role, signIn } = useShell();
  const { facility, setFacility } = useFacility();
  const [text, setText] = useState("");
  const query = text.trim();
  const recentPatients = useLocalStore(recentPatientsStore);
  const recentActions = useLocalStore(recentActionsStore);
  const search = usePatientSearch(query);

  const pages = useMemo(
    () => (role.role === "EHR" ? [...MODULES, OFFICE_MODULE] : MODULES),
    [role.role],
  );
  const ownIds = own.map((m) => m.id);

  const actions: PaletteCommand[] = [
    ...SIGN_INS.filter((r) => r.id !== signIn.id).map((r) => ({
      id: `role:${r.id}`,
      label: `Switch role to ${r.label}`,
      icon: UserCog,
      run: () => switchRole(r.id),
    })),
    ...FACILITIES.filter((f) => f !== facility).map((f) => ({
      id: `facility:${f}`,
      label: `Switch facility to ${f}`,
      icon: Building2,
      run: () => setFacility(f),
    })),
  ];
  const commands: PaletteCommand[] = [
    ...pages.map((m) => ({
      id: m.id,
      label: m.label,
      icon: m.icon,
      keywords: m.keywords,
      run: () => openModule(m),
    })),
    ...actions,
  ];

  const run = (c: PaletteCommand) => {
    close();
    if (c.id.includes(":")) rememberAction(c.id);
    c.run();
  };
  const open = (mrn: string) => {
    close();
    openPatient(mrn);
  };

  const commandItem = (c: PaletteCommand, group: string) => (
    <CommandItem key={c.id} value={`${group}:${c.id}`} onSelect={() => run(c)} className={ITEM}>
      <Row icon={c.icon}>{c.label}</Row>
    </CommandItem>
  );

  if (!query) {
    const recentCommands = recentActions
      .filter((id) => id !== active?.id)
      .map((id) => commands.find((c) => c.id === id))
      .filter((c): c is PaletteCommand => !!c)
      .slice(0, MAX_RECENT_ACTIONS);
    return (
      <Frame text={text} setText={setText}>
        {recentPatients.length > 0 && (
          <CommandGroup heading="Recent patients">
            {recentPatients.map((p) => (
              <CommandItem
                key={p.mrn}
                value={`recent:${p.mrn}`}
                onSelect={() => open(p.mrn)}
                className={ITEM}
              >
                <Row icon={History} aside={<span className="max-sm:hidden">{p.facility}</span>}>
                  <span className="font-medium">{p.name}</span>
                  <span className="ml-2 text-xs text-muted-foreground">
                    {p.mrn} · born {formatDate(p.dob)}
                  </span>
                </Row>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {recentCommands.length > 0 && (
          <CommandGroup heading="Recent actions">
            {recentCommands.map((c) => commandItem(c, "again"))}
          </CommandGroup>
        )}
        <CommandGroup heading="Pages">
          {commands.filter((c) => ownIds.includes(c.id)).map((c) => commandItem(c, "page"))}
        </CommandGroup>
      </Frame>
    );
  }

  const pageHits = rankModules(pages, query, ownIds).slice(0, 6);
  const actionHits = actions.filter((c) => scoreLabel(c.label, undefined, query) > 0).slice(0, 5);
  const patients = rankPatients(search.hits, query, {
    facility,
    recentMrns: recentPatients.map((p) => p.mrn),
  });

  const patientGroup = search.state !== "idle" && (
    <CommandGroup heading="Patients" key="patients">
      {search.state === "searching" && <Note>Searching patients…</Note>}
      {search.state === "error" && (
        <Note>Patient search failed. Change the text to try again.</Note>
      )}
      {search.state === "done" && patients.length === 0 && (
        <Note>No patient matches “{query}”.</Note>
      )}
      {patients.map((p) => (
        <CommandItem
          key={p.mrn}
          value={`patient:${p.mrn}`}
          onSelect={() => open(p.mrn)}
          className={ITEM}
        >
          <Row
            icon={UserRound}
            aside={
              <span className="text-right leading-tight max-sm:hidden">
                <span className="block">{p.facility_name}</span>
                <span className="block">
                  {p.status === "Admitted" && p.room ? `Room ${p.room}` : p.status}
                </span>
              </span>
            }
          >
            <span className="block truncate">
              <span className="font-medium">{hitName(p)}</span>
              <span className="ml-2 text-xs tabular-nums text-muted-foreground">
                {p.mrn} · born {formatDate(p.dob)}
              </span>
            </span>
            <span className="block truncate text-xs text-muted-foreground">
              {p.diagnosis || presentingComplaint(p.chief_complaint)}
            </span>
          </Row>
        </CommandItem>
      ))}
    </CommandGroup>
  );
  const pageGroup = pageHits.length > 0 && (
    <CommandGroup heading="Pages" key="pages">
      {pageHits.map((m) =>
        commandItem(
          commands.find((c) => c.id === m.id)!,
          "page",
        ),
      )}
    </CommandGroup>
  );
  const actionGroup = actionHits.length > 0 && (
    <CommandGroup heading="Actions" key="actions">
      {actionHits.map((c) => commandItem(c, "action"))}
    </CommandGroup>
  );
  const nothing = !patientGroup && !pageGroup && !actionGroup;

  return (
    <Frame text={text} setText={setText}>
      {nothing && <Note>Keep typing: a name, MRN, date of birth, diagnosis or page.</Note>}
      {pagesFirst(pages, query)
        ? [pageGroup, patientGroup, actionGroup]
        : [patientGroup, pageGroup, actionGroup]}
    </Frame>
  );
}

function Frame({
  text,
  setText,
  children,
}: {
  text: string;
  setText: (v: string) => void;
  children: ReactNode;
}) {
  return (
    <Command shouldFilter={false} loop label="Search patients and pages" className="h-auto">
      <CommandInput
        autoFocus
        value={text}
        onValueChange={setText}
        placeholder="Name, MRN, date of birth, diagnosis or page"
        className="h-12 pr-10"
      />
      <CommandList className="max-h-[min(60vh,480px)]">{children}</CommandList>
      <p className="border-t border-border px-3 py-2 text-[11px] text-muted-foreground max-sm:hidden">
        Dates of birth: 1951, 1951-12, 15 Dec 1951 or 12/15. Arrow keys to move, Enter to open.
      </p>
    </Command>
  );
}
