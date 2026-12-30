# Making SPEHR look and work like a real hospital record

SPEHR is a simulation with synthetic patients. This is the plan for making it read as a credible hospital system of its
own: not a copy of any vendor's product, and with the simulation notice on every screen and printout. It condenses five
audits, kept in `docs/design/real-ehr/`:

1. `1-conventions.md`: what real systems have in common, with sources
2. `2-clinical.md`: nursing, physician, chart, worklists
3. `3-operations.md`: login, pharmacy, lab, radiology, admissions, finance, site manager
4. `4-visual-system.md`: colours, type, spacing, frame, and the migration
5. `5-epic-expanse.md`: how the two leading systems are laid out, and the nine things SPEHR takes from them. Where it
   differs from 1 to 4, it wins

## What gives it away today

1. **Too little per screen.** 4 or 5 patients on the nursing board, 6 orders in pharmacy, 2 in radiology. A real unit
   list shows the whole unit.
2. **Cards, tiles, gradients and icons** where a real system has ruled tables.
3. **Words about the software**: "AI Engines", "Run Sample (AI Autogen)", "Ring-fenced queue", "FHIR R4 ChargeItem".
4. **Decoration in clinical colours**, emoji, pulsing dots, green "Stable" badges. In a real system normal is quiet and
   only a problem has colour.
5. **Repetition**: the facility four times on one page, "UTC" on every timestamp, three headings before the first row.
6. **Behaviour no real system would allow.** These are safety defects, so they are fixed first and separately.

## Rules for every screen

| Rule                       | Detail                                                                                                                                                                                                      |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frame                      | Application bar 40 px, tabs of open work 28 px, page bar 36 px, navigation 200 or 48 px. On a chart the patient column, 240 px, replaces the navigation; below 1024 px and on paper the patient banner does |
| Density                    | Rows 28 px (one line) or 40 px (two lines). First row of a list no lower than 200 px                                                                                                                        |
| Type                       | One family. 11, 12, 13, 16 and 20 px only. Sentence case                                                                                                                                                    |
| Colour                     | Midnight navy bar and verdigris for actions and selection, both from the S Group seal. Red and amber only for clinical severity, always with a word or H / L                                                |
| Names                      | "Anderson, Julia", then age and sex, then MRN, in that order everywhere                                                                                                                                     |
| Times                      | "21:58" today, "20 Dec 21:58" before; the clock in the bar names the zone once                                                                                                                              |
| Unknown is not none        | "Not recorded" for allergies, code status and assessments that nobody entered                                                                                                                               |
| Words                      | Verify, Sign, Collect, Discontinue. No product, engine or database words                                                                                                                                    |
| Drug, dose, result, status | Never cut off                                                                                                                                                                                               |

## What stays SPEHR's own

The layout follows what hospital systems have in common; the identity does not. The S Group seal is in the application
bar and large on the login screen with "Empowering your health"; midnight navy and verdigris come from it; chart actions
keep their icons and the signed-in person their initials. Nothing on screen claims a certification or a security state
that the simulation does not have.

## Order of work

| Step | What                                                                                                              | State                                    |
| ---- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| 0    | Safety and truth: 19 clinical and 28 departmental findings                                                        | In progress, two pull requests to `main` |
| 1    | Colours, type, shared controls; application bar, page bar, navigation, chart header                               | Done on this branch                      |
| 2    | Nursing board, chart summary                                                                                      | Done on this branch                      |
| 3    | Pharmacy as a work queue with a verification pane, then laboratory and radiology on the same pattern              | Next                                     |
| 4    | Login: choose facility, department and role on one plain screen                                                   | Next                                     |
| 5    | Physician rounding list; results and vital signs by time; medication administration record; notes list and reader | After 3                                  |
| 6    | Finance account queue, bed board, admissions, scheduling, site manager                                            | After 3                                  |
| 7    | Administration, terminology and analytics onto the same frame and tables                                          | After 3                                  |
| 8    | Remove the old components and add a lint rule so the old styles cannot come back                                  | Last                                     |

None of these steps needs a database change. Better later with new columns: medication priority and rejection reason,
lab accession and received time, radiology reader, visit number and class, DRG.

## How to check it

`npm run shots` pictures 30 screens on desktop and phone in both themes, on made-up data, with no database.

## Building blocks

- `components/common/WorkQueue.tsx`: views with counts, the list, the selected item beside it (`DetailSection` for its
  blocks). `routes/pharmacy-queue.tsx` is the example to follow.
- `components/ui/data-table.tsx`: every list. `selectedKey` marks the open row, `severity` the ones with a problem.
- `components/BoardShell.tsx` `BoardHeader`: the page bar. One per page, no second heading under it.
- `components/ui/button`, `input`, `common/StatusBadge`, `common/EmptyState`, `common/InlineError`.
- `lib/patient-name.ts` `listName`, `lib/patient-banner.ts` `bannerAgeSex`, `lib/format.ts` `formatCellTime` and
  `formatElapsed`, `lib/allergies.ts` `allergyStatus`, `lib/code-status.ts` `codeStatus`, `lib/order-status.ts`.
- Colours are tokens only: `ink`, `ink-2`, `ink-3`, `line`, `surface`, `surface-2..4`, `teal`, `critical`, `warning`,
  `success`, `info` and their `-soft` and `-line`. No `slate-`, `red-`, `amber-`, hex values, gradients or shadows.
