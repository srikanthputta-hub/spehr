# SPEHR visual system: audit and specification

**How counted.** A TypeScript-AST script read every non-test `.ts/.tsx` under `src` (421 files), took class names from string literals (comments excluded) and JSX elements by tag; `/office` is excluded because it is an internal page. Scripts: `/tmp/claude-0/s/753031417981/scratchpad/work4/` (`census.cjs`, `rep.cjs`, `per.cjs`, `col.mjs`). Pixels were read from the 1440x900 pictures. "Hand-made" counts are pattern matches (about ±10%). "After" row counts are calculated, not rendered.

**Verdict.** The tokens, the shared table and the chart are sound. Three things break the EHR look: the frame spends 137 to 207 px before content; five department screens wear a navy "telemetry" costume (`ClinicalShell.tsx`); and the admin area (8,000+ lines) predates the system.

## 1. Inventory of inconsistency

| Item                             | Distinct / uses                                                                                              | Where it clusters                                                                                  |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Font sizes                       | **27 / 1,597**; 824 are arbitrary values; 281 are below 11 px                                                | system-admin 203, ValueSetLibrary 88, admissions-board 53, physician-board 50                      |
| Radii                            | **20 / 746** (md 255, plain 186, full 99, lg 83, xl 61)                                                      | system-admin 88, admissions-board 39                                                               |
| Shadows                          | **16 / 127**                                                                                                 | ui primitives 36, system-admin 16                                                                  |
| `td` / `th` padding combinations | **23 / 16** (plus cells with none of their own)                                                              | everywhere outside `DataTable`                                                                     |
| Table implementations            | **42 raw `<table>` in 32 files**, `DataTable` (13 uses), `ReportTable` (40), a local `Table` in PrintSummary | admin/dictionary 10, chart 9, worklists 6                                                          |
| Page headers                     | `BoardHeader` on 13 routes, then a second title below it; 10 `h1` styles                                     | system-admin, analytics                                                                            |
| Section titles                   | **25** `h2`, **14** `h3`, 4 `h4` styles, plus gradient `SectionHeader` (8 uses)                              | system-admin, admin-dashboard, admissions-board                                                    |
| Status pills                     | `StatusBadge` 53, ui `Badge` 3, `StatusPill` 1, about **99 hand-made in 56 styles**                          | system-admin 25, AuditCard 8, ValueSetLibrary 8                                                    |
| Buttons                          | `Button` 122; **227 raw `<button>` in 112 styles**                                                           | dictionary 38, network-dashboard 41, chart 23                                                      |
| Cards                            | about **98 hand-made in 40 styles**; `ui/card` is imported by nobody; chart has its own `Card`               | system-admin 15, physician-board 7                                                                 |
| Gradients                        | 9                                                                                                            | ClinicalShell 2, gateway 2, system-admin 2, AutoApiCard, TerminologyStatusStrip, RadiologyFhirCard |
| Uppercase + tracking             | **198** strings, 13 tracking values                                                                          | system-admin 60, physician-board 16, admin 39                                                      |
| Monospace                        | 230                                                                                                          | system-admin 41, dictionary 52, finance 18                                                         |
| Raw palette classes              | **2,415 in 216 names**, against 1,180 token classes                                                          | dictionary 717, system-admin 457, admin 303                                                        |
| Purple family / cyan             | 127 / 25                                                                                                     | admin, physician-board / ClinicalShell                                                             |
| Literal hex classes              | 37                                                                                                           | gateway 18, ClinicalShell 10                                                                       |
| Icon sizes                       | 8 (3.5: 151, 4: 138, 3: 69)                                                                                  |                                                                                                    |
| Info buttons (`InfoHint`)        | **57 in 24 files**, 24 px sky-blue discs                                                                     | system-admin 11, admin-dashboard 5                                                                 |
| Pulse / ping                     | 19                                                                                                           | ClinicalShell, admin                                                                               |

24 of the 46 `ui` files are imported by nothing outside `ui` (sidebar, card, table, carousel, menubar...).

**Startup and telemetry decoration to remove**

| Decoration                                                                                                                 | Where                                                                                |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Green "AI Engines" chip on 13 screens                                                                                      | BoardShell:40                                                                        |
| `ModuleRibbon`: "CLINICAL SYSTEM · EDM", pulsing dot, mono cyan figures; repeats facility, person and counts already shown | physician, pharmacy, lab, radiology, ancillary                                       |
| "LIVE", "Auto-Updating", "Ring-fenced queue", "RxQueue"                                                                    | lab:629,792; pharmacy:646,875; radiology:300,441; nursing:664; NlpAuditLogsPanel:170 |
| "Run Sample (AI Autogen)"                                                                                                  | lab:702                                                                              |
| "AI Reviewed", "AI AUTO-RESOLVED"                                                                                          | AuditCard:376; system-admin:2651,2698                                                |
| "Network secure", "TLS 1.3", "HIPAA mode": claims, not facts                                                               | index:116-121                                                                        |
| "Enterprise Event Ledger", "Global Network Analytics ... telemetry"                                                        | system-admin:4785; analytics:112                                                     |
| `[CLINICAL]` in brackets and mono                                                                                          | system-admin audit tab                                                               |

Automation state is a real function, so it stays, quietly (section 2). AI authorship of a clinical draft must also stay marked (PatientFlowCensusLog:376,483) as plain text: "Drafted by automation, not verified".

**Emoji in rendered text: 83 in 24 files, plus 8 `✓`/`✗` marks** (line numbers checked against the source)

| File                                                                    | Lines                                                                                                                                           |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| lib/clinical-alert.ts                                                   | 51 🆘, 52 🫁, 53 🥶, 54 📉, 56 💨💨, 57 🌡️, 58 🐢, 59 ⚡, 60 💨, 61 💨, 62 🫁, 68 🚨, 70 ❤️, 72 🩸, 74 🧠, 79 🩺, 80 🩺, 81 🟢                  |
| routes/system-admin.tsx                                                 | 746 ⚙️, 796 🏥, 823 🩺, 881 🎛️, 904 🏥, 1343 👥, 3523 🏥, 4133 ⚠, 4137 ✓, 4215 🔍, 4226 ✓✗, 4272 ↗, 4785 📜, 5594 📚, 5602 🏥, 5764 🔎, 5770 ⚠️ |
| routes/physician-board.tsx                                              | 545 🚨, 576 ↗, 637 🔄, 746 🔄, 916 💊, 927 🧪, 937 ✍️, 947 🚪                                                                                   |
| routes/admin-dashboard.tsx                                              | 673 📥, 744 ✅, 759 ❌, 781 ⚠️, 864 👥, 940 ⏱, 1014 📊                                                                                          |
| lib/safety-alerts-engine.ts                                             | 520 ⚠, 586 🔴, 587 🔴, 740 ⚠, 821 ⚠                                                                                                             |
| lib/cds-order-sets.ts; lib/care-gaps.ts                                 | 24 🔴, 37 🔴, 50 🔴, 67 ⚠; 363 🔴                                                                                                               |
| routes/nursing-board, lab-board                                         | 632 ⚠, 798 🚨; 702 ⚙️, 790 🗄️                                                                                                                   |
| routes/pharmacy-queue, radiology-board, finance-board, admissions-board | 873 💊; 439 🖼️; 466 ⚠; 1421 ⚠                                                                                                                   |
| components/PatientFlowCensusLog                                         | 844 🛏️                                                                                                                                          |
| components/admin                                                        | AutoApiCard 134 ✓, 149 ✗, 152 ✓, 156 ✗, 261 🧹, 292 🩻; Step8Surfacing 200 ⚡; QaGovernanceQueue 106 ✓                                          |
| components/admin/dictionary                                             | CrossMapStudio 419 🔀, 486 🔀, 585 ▶, 676 ⚡; ValueSetLibrary 860 📚, 1427 ⚡; AuditCard 399 ⚠; TerminologyStatusStrip 118 🔬; board-ui 75 ▶    |
| components/patient, physician                                           | SafetyAlertBanner 76 ⚠; DischargeConformanceBanner 65 ⚠; PatientSafetyAlertQueue 114 ⚠                                                          |

Two traps:

- **Alert messages are stored with their symbol** by SQL triggers and edge functions (`20261222160000_medication_safety.sql:308`, `_shared/safety-alerts-matching.ts:374`). Strip the symbol when rendering; do not change what is stored.
- AutoApiCard:297 decides success with `startsWith("✓")`. Replace it with a status field.

## 2. The frame

**Today, 1440x900**

| Screen                                                    | Bars before content                                            | Bar px  | First data row at                                   |
| --------------------------------------------------------- | -------------------------------------------------------------- | ------- | --------------------------------------------------- |
| Finance, site, analytics, admissions home, admin controls | 3 (strip 24, top 48, title 65)                                 | 137     | finance 397, analytics table 846                    |
| Census, scheduling, tasks, other admin tabs               | 4 (+ breadcrumb 29)                                            | 166     | census 326, audit 333, FHIR 356, **dictionary 794** |
| Nursing                                                   | 4 (+ search 49)                                                | 186     | 535                                                 |
| Worklists                                                 | 4 (+ tabs 53)                                                  | 190     | 282                                                 |
| Physician, ancillary                                      | 4 (+ ribbon 42)                                                | 179     | physician 392                                       |
| Pharmacy, lab, radiology                                  | **5**                                                          | 207     | pharmacy table 565, lab 274                         |
| Chart                                                     | **6** (strip, top, breadcrumb, toolbar 47, banner 61, tabs 41) | 250     | 418 with an alert                                   |
| Bed board, gateway                                        | strip + own header                                             | 61 / 24 | 77 / –                                              |

Dictionary and FHIR also carry 64 px of blank space from an empty wrapper (`system-admin.tsx:727`).

**What repeats**

- Title: on Medical Dictionary it appears in the rail, breadcrumb, page title and section title, then "Value Set Library" twice.
- Search: the global search sits near a second box called "Search..." on nursing, census, chart, finance.
- Facility: user menu, "Select Facility Network" (system-admin:3523, 5602), the analytics chips, the ribbon and panel titles. "Memorial Hospital" shows three times on Pharmacy.
- Navigation: the chart toolbar's Return To, Home, Trackers and Suspend repeat the rail and user menu.
- Theme: the strip has a switch and analytics has its own; in the dark theme analytics stays white.

**New frame: two bars, 76 px; chart 124 px**

| Part                | Size                                                | Contents, left to right                                                                                                                                                                                                                                                                 |
| ------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Application bar** | 40 px, `bar` fill, white text, fixed, above dialogs | Rail toggle 28 · 20 px mark + "SPEHR" 13/600 (cell as wide as the rail) · **facility menu** · **the only search** ("Find patient or page", 320x28, Ctrl K) · space · **simulation tag** · "Automation off" or "Checking automation" only when true · 22:34 UTC · user menu (name, role) |
| **Page bar**        | 36 px, `panel`, bottom line                         | `h1` 16/600, with the parent as a 12 px link before it ("Command Center › Audit log") · 12 px context (person, unit, counts) · space · page actions, one primary at most                                                                                                                |
| **Rail**            | 200 px; 48 collapsed                                | Rows 28 px, 13 px text, 16 px icon, gap 8, padding 12; group labels 11/600; `canvas` fill, right line. Selected: `brand-soft` + 3 px bar, no rounding. Recent patients: one line, name + MRN, max 5. "Other workspaces" as today                                                        |
| **Chart**           | banner 48 + tabs 36                                 | Banner in place of the page bar: back arrow, name 16/600, age/sex, DOB, MRN, allergies, code status, location, complaint. Tabs left; Orders, Document, Sign, Workload (n), Discharge and More right                                                                                     |
| Content             | 12 px gutter, full width                            | Drop `max-w-6xl` and `py-8` on admin tabs                                                                                                                                                                                                                                               |

Rules

- `BoardHeader` becomes the page bar with the breadcrumbs. No second title.
- A box that narrows a list is called "Filter", 28 px, in the table's own toolbar. "Search" means the global one; the chart keeps its own, in the tab row.
- Facility moves out of the user menu into its own control. Admin screens that need "All facilities" put it in the page bar as "Scope".
- Theme moves to the user menu, which also says when automation is on.

**Simulation marking.** Keep the wording "SIMULATION · SYNTHETIC DATA". On shell pages it is a tag in the application bar: 20 px, white 11/600, 1 px white outline, no pulse, no severity colour. It stays above dialogs, the bed board and the wall display because `--sim-strip-h` becomes the 40 px bar and overlays start below it. The gateway keeps a thin 20 px strip. The printed line is unchanged. The tag never collapses to an icon.

**Widths**

| Width | Behaviour                                                                                                                                                                                                                                                            |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1024  | Rail 48. Search 220. Tag, clock, facility short name stay; user shows initials. Page-bar context truncates first. Chart actions keep Orders and Sign, the rest go under More                                                                                         |
| 390   | One 44 px bar: mark, tag in full, search icon, initials (92 px today with a finger-sized strip, 72 in the pictures). Page bar 40: title, then actions under "…"; facility below the title at 11 px. Bottom navigation 56 unchanged. Chart banner keeps its two lines |

## 3. Density and type

| Token  | Size / line | Use                                                               |
| ------ | ----------- | ----------------------------------------------------------------- |
| `2xs`  | 11 / 14     | units, reference ranges, group labels; the minimum                |
| `xs`   | 12 / 16     | table headers, secondary text, buttons, badges                    |
| `sm`   | 13 / 18     | body, cells, inputs, panel titles (600)                           |
| `base` | 16 / 20     | page title, patient name; also phone inputs, so iOS does not zoom |
| `lg`   | 20 / 24     | key figures only                                                  |

Weights 400, 600, and 700 for critical values. Inter everywhere with `tabular-nums` in tables; monospace only for JSON, code payloads and OIDs, not for MRNs, times, rooms or vitals. No uppercase tracking: sentence case.

| Value               | Before                         | After                                                                  |
| ------------------- | ------------------------------ | ---------------------------------------------------------------------- |
| Row, compact        | 28.5 (31.5 with a pill)        | **27** (4 + 18 + 4 + 1)                                                |
| Row, comfortable    | 40.5; 50 to 89 when cells wrap | **31**; two-line rows 45, only when the second line is needed          |
| Default density     | comfortable                    | compact for queues, census, audit; comfortable elsewhere               |
| Cell padding        | 39 combinations                | 8 px sides, 4 or 6 px top and bottom                                   |
| Table header        | 41 px, 33 dark on FHIR         | 28 px, 12/600, `canvas` fill                                           |
| Table toolbar       | 45 px plus a 48 px title bar   | one 32 px row: title, count, filter, columns, density, CSV             |
| Scroll area         | fixed 560 px                   | fills the window; page scroll only for documents                       |
| Panel header        | 36 to 48, gradient or tinted   | 32 px, 13/600, bottom line, no icon                                    |
| Panel padding / gap | 16 to 24 / 24                  | 12 / 12                                                                |
| Spacing steps       | many                           | 4, 8, 12, 16, 24                                                       |
| Radius              | 20 values, base 10 px          | 2 (badge), 3 (control), 4 (panel, dialog); full for avatars and counts |
| Border / shadow     | both                           | 1 px line; shadow only on menus and dialogs                            |
| Buttons, inputs     | 32 to 40                       | 28 (24 inside rows, 32 in dialogs); 44 on touch, as now                |
| Icons               | 8 sizes                        | 14 in rows and buttons, 16 in navigation                               |
| Badge               | up to 24 px, bold              | 18 px, 12/600, tint + line; plain text for normal states               |

**Two surfaces only**: `canvas` (page, rail, table headers) and `panel` (white). No card inside a card, no zebra striping.

**Rows visible at 1440x900.** After: 40 + 36 + 12 + 32 + 28 = first row at 148, and 740 px of rows.

| Screen                | Before | After (estimate)                                            |
| --------------------- | ------ | ----------------------------------------------------------- |
| Audit log             | 16     | 27                                                          |
| Patient census        | 8      | 19, all of them (27 fit)                                    |
| FHIR                  | 10     | 27, or 16 with the complaint line                           |
| Status board          | **4**  | 18, all of them, with vitals in five columns (about 21 fit) |
| Physician census list | 6      | 15                                                          |
| Pharmacy history      | 5      | 22                                                          |
| Lab queue             | 5      | 8, all of them                                              |

The status board columns come to about 1,206 of 1,216 px, so they need a check at real width; under 1,440 fold vitals to two lines (about 16 rows).

## 4. Colour

One accent, **petrol** (hue 236), between today's teal and navy. Values are `oklch(L C H)`; hex is computed.

| Token                | Light                                            | Dark                                            | Use                            |
| -------------------- | ------------------------------------------------ | ----------------------------------------------- | ------------------------------ |
| canvas               | .955 .006 245 `#edf1f4`                          | .185 .012 250 `#0f1318`                         | page, rail, headers            |
| panel                | 1 0 0 `#ffffff`                                  | .23 .014 250 `#181e23`                          | all content                    |
| popover              | 1 0 0 `#ffffff`                                  | .26 .016 250 `#1e252c`                          | menus, dialogs                 |
| hover                | .965 .012 235 `#ecf5fb`                          | .275 .018 245 `#202930`                         | rows, menu items               |
| track                | .905 .01 245 `#dae0e6`                           | .34 .016 250 `#323940`                          | meters, skeletons              |
| ink                  | .24 .02 250 `#182029`                            | .94 .006 250 `#e8ebef`                          | text                           |
| ink-2                | .39 .022 250 `#3c4651`                           | .84 .01 250 `#c6cbd1`                           | labels                         |
| ink-3                | .475 .022 250 `#535d68`                          | .745 .014 250 `#a6adb5`                         | secondary                      |
| line                 | .88 .01 245 `#d2d8de`                            | .34 .016 250 `#323940`                          | dividers                       |
| line-strong          | .76 .014 245 `#aab2ba`                           | .46 .018 250 `#515962`                          | header rule                    |
| input                | .63 .02 245 `#7f8b95`                            | .58 .02 250 `#727c86`                           | field borders                  |
| bar                  | .33 .055 238 `#16394e`                           | .27 .045 238 `#0e293a`                          | application bar                |
| bar-line             | .45 .055 238 `#375a70`                           | .4 .045 238 `#304b5d`                           | dividers and fields in the bar |
| brand, ring          | .43 .085 236 `#115678`                           | .8 .075 232 `#8cc7e6`                           | links, focus                   |
| brand-fill           | .43 .085 236 `#115678`                           | .46 .085 236 `#1d5f81`                          | primary button                 |
| brand-soft           | .925 .028 232 `#d5eaf6`                          | .325 .045 236 `#1b3848`                         | selection                      |
| brand-line           | .7 .075 234 `#6ea7c6`                            | .56 .075 235 `#457c9a`                          | selection edge                 |
| critical             | .475 .185 27 `#ac1117`                           | .78 .125 24 `#fd9690`                           | critical, allergy              |
| critical-soft / line | .95 .026 25 `#ffe8e6` / .76 .11 25 `#ef958e`     | .3 .065 22 `#491f1f` / .5 .12 24 `#9c4340`      |                                |
| critical-fill        | .505 .195 27 `#bb161b`                           | .51 .18 27 `#b72725`                            | counts, destructive            |
| warning              | .465 .105 65 `#814b00`                           | .84 .115 80 `#f2c26f`                           | abnormal, held, overdue        |
| warning-soft / line  | .955 .05 88 `#feefcb` / .79 .115 82 `#dfb35f`    | .31 .045 74 `#3e2d15` / .5 .08 76 `#7d5d2a`     |                                |
| success              | .445 .095 152 `#226339`                          | .8 .11 152 `#86d29b`                            | given, resulted                |
| success-soft / line  | .955 .026 152 `#e4f6e8` / .78 .075 152 `#94c6a0` | .285 .04 154 `#193021` / .46 .065 154 `#396347` |                                |
| neutral              | .42 .022 250 `#444e59`                           | .83 .012 250 `#c2c8cf`                          | ordered, admitted, draft       |
| neutral-soft / line  | .94 .007 245 `#e7ecf0` / .79 .012 245 `#b4bcc2`  | .3 .016 250 `#282f36` / .45 .018 250 `#4e565f`  |                                |

**Contrast** (computed with the repository's own `contrastRatio`): 56 text pairs per theme, 0 below 4.5:1. The lowest is ink-3 on brand-soft, 5.37 light and 5.46 dark. White on `bar` is 12.1 / 15.0, on `brand-fill` 8.0 / 7.0. Nine marks per theme (focus ring, field borders), 0 below 3:1; the lowest is `input` on canvas at 3.06. Today's field border is 1.53:1.

- **Selection**: `brand-soft`, ink text, 3 px `brand` bar. Never a dark-filled row, as physician and pharmacy have now.
- **Focus**: 2 px `ring`, offset 1; white inside the application bar.
- **Links**: `brand`, underlined on hover, and always underlined inside sentences.
- **Severity** always comes with a word or H/L. Red, amber and green never mean "on", "live", "revenue up" or a department.

| Today                                  | Becomes                                                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Teal (`--teal`, `--teal-fill`, accent) | petrol, by value first and by name later. The logo keeps its green; Memorial keeps its series colour, inside charts only |
| Navy (`--navy`, `--primary`)           | `brand-fill` for buttons, `bar` for the bar                                                                              |
| `--navy-ink`                           | ink; brand when it is a link                                                                                             |
| Purple family, 127 uses                | neutral, through the existing palette map                                                                                |
| Cyan, 25 uses, and `--info`            | cyan goes with the ribbon. `--info` takes the neutral values, because "Ordered" and "Admitted" are not severities        |
| Toolbar `#2c2c2c`, gateway hex         | removed; gateway on `canvas` with a white sign-in panel                                                                  |
| `--nd-*` neutrals and accent           | same values as the app; facility series colours stay                                                                     |

## 5. Migration

**One change, many screens**

| Change                                                                                                                   | Reaches                                                               |
| ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| `styles.css` values, `--radius`, `--text-*` sizes, purple and info map                                                   | all 30 screens; the map already covers 2,228 of the 2,415 raw classes |
| `BoardShell.tsx`, `components/shell`                                                                                     | 13 routes and the chart                                               |
| `DataTable` padding, header, toolbar, fill height                                                                        | 13 tables; analytics follows with `ReportTable` (40)                  |
| `ClinicalShell.tsx` restyled in place, same props: ribbon to a plain 28 px line, `SectionHeader` to a 32 px panel header | 5 department screens at once                                          |
| `StatusBadge`, `Button`, `Input`, `InfoHint` (14 px grey glyph, 24 px target)                                            | 53, 122, 55 and 57 uses                                               |
| `chart/styles.ts`                                                                                                        | all 9 chart tables                                                    |

**Edited by hand**

| File                                                                | Lines | Raw classes / arbitrary sizes | Effort |
| ------------------------------------------------------------------- | ----- | ----------------------------- | ------ |
| components/admin/dictionary/*                                       | 8,633 | 717 / 118                     | L      |
| routes/system-admin.tsx                                             | 5,880 | 457 / 133                     | L      |
| components/admin/*                                                  | 2,132 | 303 / 88                      | M      |
| routes/physician-board.tsx                                          | 1,234 | 77 / 18                       | M      |
| routes/nursing-board.tsx (raw table to `DataTable`, vitals columns) | 950   | 39 / 13                       | M      |
| routes/admissions-board.tsx + components/admissions                 | 3,112 | 135 / 43                      | M      |
| routes/admin-dashboard.tsx                                          | 1,095 | 91 / 11                       | M      |
| routes/pharmacy-queue, lab-board, radiology-board                   | 2,195 | 72 / 17                       | M      |
| components/chart + components/patient                               | 5,989 | 67 / 196                      | M      |
| components/orders + components/physician                            | 1,830 | 158 / 52                      | M      |
| routes/finance-board + components/finance                           | 1,270 | 93 / 16                       | S      |
| routes/index.tsx (gateway)                                          | 252   | 19 / 10                       | S      |
| ancillary, tasks, worklists, analytics routes                       | 973   | 19, 17, under 4, 27           | S      |
| components/network-dashboard                                        | 6,423 | 0 / 39                        | S      |

**What pins the current look**

| Test                                                                                            | Pins                                                                                                                                                                            |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `theme-tokens.test.ts`                                                                          | token names in `theme-tokens.ts`, plain `oklch()`/hex (no `var()` in checked pairs), and every light token repeated in dark. Put non-colour tokens in the separate layout block |
| `e2e/admin.spec.ts` 64, 71, 87, 90                                                              | "Manual Mode", "Checking mode", "AI Engines"                                                                                                                                    |
| `e2e/admin.spec.ts` 22-27                                                                       | headings "User Directory", "Event Ledger", "Value Set Library", "FHIR Interoperability"                                                                                         |
| `e2e/gateway.spec.ts` 5-11, 39                                                                  | `h1` text, including "Command Center"                                                                                                                                           |
| `e2e/helpers.ts`                                                                                | "Change facility or role" button, "Main" navigation, "Patient banner", chart tool names, dialogs that fit 530 px                                                                |
| `e2e/nursing.spec.ts` 28-38                                                                     | "Open Chart" link, "Hypoxia", search box name                                                                                                                                   |
| `NavRail.test.tsx`, `nav-config.test.ts`                                                        | "Signed in as...", rail labels, breadcrumb labels                                                                                                                               |
| `wave3-step2.test.ts` 94, 174, 339, 853; `care-gaps.test.ts` 715-718; `will-drive.test.tsx` 109 | emoji in labels                                                                                                                                                                 |

No test compares pictures. `npm run shots` before and after each step is the check.

**Order and split.** Piece 1 starts with a small commit: token values, new sizes, and the layout block moved to `src/styles/layout.css`. Piece 2 first moves the automation tests from `admin.spec.ts` to a new `frame.spec.ts`. After that nobody shares a file.

| #   | Piece                    | Owns                                                                                                                                                                          | Effort |
| --- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| 1   | Foundation               | `styles.css`, `theme-tokens*`, `components/ui`, `components/common`, `ClinicalShell.tsx`                                                                                      | M      |
| 2   | Frame                    | `components/shell`, `BoardShell`, `SimulationStrip`, `PrintFrame`, `__root`, `layout.css`, `frame.spec`, `gateway.spec`, `helpers.ts`, gateway page                           | M      |
| 3   | Administration           | `system-admin.tsx`, `components/admin/**`, `admin.spec`                                                                                                                       | L      |
| 4   | Clinical boards          | nursing, physician, worklists, tasks; `components/physician`, `orders`, `worklists`; `lib/clinical-alert`, `cds-order-sets`, `care-gaps`, `safety-alerts-engine`; their tests | L      |
| 5   | Departments and business | pharmacy, lab, radiology, ancillary, finance, site; `components/finance`, `PatientFlowCensusLog`, `PatientCommsInbox`, `PatientReportedVitals`                                | M      |
| 6   | Desk, chart, analytics   | admissions, `components/admissions`, `patient.$mrn`, `components/chart`, `patient`, analytics route, `components/analytics`, `network-dashboard`                              | M      |

1. Pieces 1 and 2 ship first. Every screen changes at once and nothing breaks, because props and names stay.
2. Pieces 3 to 6 run together. Each screen: remove the second title, emoji and chips; move tables to `DataTable`; swap arbitrary sizes for the five; take pictures.
3. Last, one commit deletes `ClinicalShell.tsx` and the unused `ui` files, renames teal/navy tokens, and adds a lint rule against `text-[..px]`, raw palette classes and emoji.

Until step 2 finishes, screens mix new frame and old bodies; merge 3 and 4 before showing it.

## 6. Keep

- Semantic tokens with a contrast test in both themes, and the map from palette names to tokens: they make this migration cheap.
- `DataTable`: sorting, keyboard rows, column show/hide and resize, density, CSV, all four states.
- The chart: patient banner that never scrolls away, seven plain tabs, results with reference range and trend, MAR grid, problem-oriented summary.
- Severity said in words as well as colour; row stripes for critical rows.
- One role-based rail, recent patients, the command palette, and phone navigation with 44 px targets.
- UTC, unambiguous dates, tabular numerals.
- Visible focus, reduced motion, print layouts, quiet dashboard charts.
- A permanent simulation notice in neutral grey, never in a severity colour.
