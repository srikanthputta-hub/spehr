# Network dashboard: plan and design

Where it lives: System Admin, Network Analytics tab (`/system-admin?tab=analytics`).
Design to approve: `docs/dashboard/mockup.html` (open it in a browser; all seven pages work). Stills: `mockup-light.png`, `mockup-dark.png`.
Status: proposal. Nothing here has been built, migrated or deployed. All figures were read from the live database (`qxyvmvtecnnwqeqaouzh`) with SELECTs on 21 Dec 2026 between 22:31 and 22:36 UTC.

## 1. Summary

- Seven pages: Executive overview, Capacity and flow, Quality and safety, Orders and results, Revenue cycle, Terminology intelligence, Facility compare.
- The live data supports nearly all of it today. The exception is history: only the last 24 to 28 hours is complete, because of the 36-hour purge.
- So the first thing to build is a small hourly snapshot table. It collects history from the day it ships, and history not collected cannot be recovered.
- The browser never receives raw rows for a chart. It gets small pre-aggregated "cubes" from database functions and cross-filters them locally, so clicks need no round trip.
- The chart library stays Recharts, already in the repo. No new dependency is needed.

## 2. What the data can and cannot support

### 2.1 Findings that shape the design

1. **Seven days of patients are present, but they are not a trend.** The purge removes non-admitted patients 36 hours after admission, except those with an open follow-up appointment. 14 to 19 December therefore holds only patients on the recall list (22, 72, 86, 89, 105 and 120 rows), against 309 admissions in the last 24 hours. Charted directly, it would look like steep growth.
2. **Complete windows:** admissions 36 hours; discharges, invoices and hourly census about 28 hours (stays run 5 to 8 hours). The dashboard offers 6, 12 and 24 hours until snapshots exist. Comparisons use the last 12 hours against the prior 12, which is always complete.
3. **The current tab has a wrong label.** "Discharges, Last 48h" counts every discharged row, now 931 rows over 7 days. The true 24-hour figure is 306. "Total Network Admissions, All time" (1,016) is also only the retained rows. The new dashboard replaces both.
4. **Labs are not empty.** There were about 200 orders and 199 results, 10 of them critical. All of it starts at 20:10 UTC on 21 December, as do safety alerts, order set suggestions, NLP logs and vitals. I did not establish why. Until 24 hours have passed, these visuals say "since 20:10 UTC".
5. **57% of invoices carry an unspecified diagnosis** (173 of 306 in 24 hours are ICD-10 R69). This is the most useful quality signal in the data, so it is a headline.
6. **Department is missing on admissions before 14:00 UTC on 21 December** (107 of 308 in the 24-hour window) and present on all since. The gap should age out within a day. "Not recorded" stays visible, not hidden.
7. **Turnaround times are simulator constants:** labs about 8 seconds, imaging 3.0 minutes, medications 2.0 minutes, payment 185 minutes. They are shown once and labelled, never ranked by facility.
8. **Safety alerts are almost all closed automatically** (all 61 decided alerts are "Rejected"; the median is about 1 minute). "Alert response time" would measure the simulator, so the pages show volume, rule and facility instead.

### 2.2 Tables, rows and feasibility

| Table | Rows | Range | Use |
|---|---|---|---|
| `patients` | 1,016 (85 admitted) | 14 Dec to now, complete for 36 h | census, flow, stay, department, payer |
| `bed_management` | 100 (20 per facility) | current state only | occupancy, turnover |
| `fhir_invoices` / `fhir_payment_notices` | 1,008 / 966 | 7 days, complete for about 28 h | billed, collected, open |
| `fhir_charge_items` | 8,386 | same | charge mix |
| `medication_orders` | 797 | 36 h | volumes, status |
| `radiology_orders` | 213 | 36 h | volumes, modality |
| `lab_orders` / `lab_results` | 202 / 199 | since 20:10 | volumes, flags |
| `clinical_safety_alerts` | 62 | since 20:10 | alerts by rule |
| `cds_suggestions` | 41 | since 20:10 | order sets, care gaps |
| `conditions` / `procedures` | 1,340 / 471 | 36 h | cohorts |
| `fhir_appointments` | 695 open recalls | to 4 Jan 2027 | arrivals forecast (66 in the next 24 h) |
| `custom_value_sets` | 28 (24 published, 4 deprecated) | durable | terminology |
| `value_set_uses` / `value_set_reads` | 54 / 22 | reads since 11 Dec | adoption |
| `terminology_requests` / `vsac_authoring_packets` | 378 / 88 | durable | pipeline |
| `value_set_audit_findings` | 34 (none open) | durable | audit |
| `retired_mrns` | 26,244 | since 25 Sep, durable | patients completed per day |

Empty or unusable today, and what would feed them:

| Visual idea | Why it is empty | What would feed it |
|---|---|---|
| Deterioration (NEWS2), rapid response | `vitals_simulation_enabled` is off, so there is one reading per patient and no alerts | turn vitals simulation on (it was a costly job: 122 ms every minute) |
| Transfers between facilities | `patient_transfers` is empty | a transfer generator |
| NLP review queue | `nlp_qa_queue` is empty; 69 audit rows are all "pending" | the review workflow |
| Nurse or physician workload ratios | `assigned_patient_count` is 0 everywhere; `hospital_staff` has one person per role per facility | real assignment data |
| Denials, payer mix of payment | every payment is automatic and in full | a denial or portal payment generator |
| Emergency triage and wait stages | only admission, target and actual discharge times exist | triage, bed request and bed assigned timestamps |

## 3. Audience and principles

| Reader | Question | Starts on |
|---|---|---|
| Network executive | Are we full, moving and billing? | Executive overview |
| Facility director | How does my site compare, and what needs action now? | Facility compare, Capacity and flow |
| CMIO and quality | Which rules fire, and is coding good enough? | Quality and safety |
| Revenue cycle | What was billed and what is open? | Revenue cycle |
| Terminology steward | Which value sets are earning their place? | Terminology intelligence |

Principles:

1. One headline per page, then the evidence for it.
2. Every number states its window. No figure implies history we do not hold.
3. A facility keeps its colour on every page and under every filter.
4. A visual that cannot honour a filter says so on its card ("Facility filter only", "Network only").
5. Every chart has a table view and a CSV download.

## 4. Pages and visuals

Refresh classes: **A** 15 seconds, **B** 60 seconds, **C** 5 minutes. The function names are defined in section 6.

### 4.1 Executive overview

| Visual | Source | Refresh | Today |
|---|---|---|---|
| Bed occupancy with a bar per facility | `nd_now` (`bed_management`, `patients.status`) | A | 85%, 85 of 100 |
| KPI: admissions, with sparkline and change | `nd_flow_cube` (`admission_time`) | B | 308 |
| KPI: discharges | `nd_flow_cube` (`discharge_time`) | B | 306 |
| KPI: average length of stay | `nd_flow_cube` | B | 6.5 hours |
| KPI: past target discharge | `nd_now` (`target_discharge_at < now()`) | A | 51 of 85 (60%) |
| KPI: billed | `nd_flow_cube` (`fhir_invoices.total`) | B | $331.2K |
| KPI: open receivables | `nd_now` (`status = 'issued'`) | A | $56.6K, 42 invoices |
| Census by facility, stacked area against beds | `nd_census_series` | B | 85 now, 80 to 85 over 28 hours |
| Needs attention: rule-based list with links | derived in the browser | A | 4 items |
| Admissions by department, ranked bars (filter) | `nd_flow_cube` | B | Cardiology 34, Pulmonology 34 |
| Arrivals heatmap, facility by hour | `nd_flow_cube` | B | peak 8 at County |
| Admissions by payer (filter) | `nd_flow_cube` | B | Kaiser Permanente 53 |
| Facility scorecard with in-cell bars | all of the above | B | 5 rows |

Attention rules are plain thresholds in one file: past target above 80% or occupancy at 95% is "Act now"; 55% or 90% is "Watch".

### 4.2 Capacity and flow

| Visual | Source | Refresh | Today |
|---|---|---|---|
| KPIs: admitted, free, net flow, past target, returning, booked | `nd_now`, `nd_flow_cube` | A/B | 85; 13 (2 in turnover); +2; 51; 23%; 66 |
| Admissions above and discharges below the line, by hour | `nd_flow_cube` | B | 7 to 15 an hour each way |
| Hours since admission, current patients | `nd_now` | A | 0 to 6 hours |
| Bed board, one tile per bed | `nd_now` | A | 85 occupied, 2 turnover, 13 free |
| Facility by department matrix | `nd_now` | A | Cardiology at City General, 13 |
| Patients completed per day | `nd_history` (`retired_mrns`) | C | about 250 a day |

Later: a discharge forecast from `target_discharge_at` and booked recalls.

### 4.3 Quality and safety

| Visual | Source | Refresh | Today |
|---|---|---|---|
| KPIs: alerts, waiting, orders stopped, care gaps, critical labs, unspecified diagnosis | `nd_quality_cube` | A/B | 62; 1; 14; 5; 10; 57% |
| Alerts by rule | `clinical_safety_alerts.rule_id` | B | High acuity 19 |
| Rule by facility heatmap | same | B | Memorial leads with 29 |
| Condition cohorts from published value sets | `nd_quality_cube` | C | Hypertension 58 |
| Order sets suggested | `cds_suggestions` | B | Acute coronary syndrome 16 |
| Unspecified diagnosis rate by facility | `fhir_invoices.primary_diagnosis_icd10` | B | Srik 69%, Memorial 36% |

Also worth adding: Auto Doc runs that started more than an hour ago and still say "running" (87 of 256).

### 4.4 Orders and results

| Visual | Source | Refresh | Today |
|---|---|---|---|
| KPIs: medication, lab and imaging orders; two turnarounds; critical results | `nd_orders_cube` | B | 565; 202; 167; 2.0 and 3.0 min; 10 |
| Orders by facility, in-cell bars | same | B | City General 149 medications |
| Lab results by flag, network and per facility | `lab_results.flag` | B | 54% normal; 6 of 10 critical at City General |
| Imaging by modality | `radiology_orders.modality` | B | X-ray 98 |
| Most ordered labs and medications | same tables | C | Creatinine 34; Lisinopril 236 (36 h) |

### 4.5 Revenue cycle

| Visual | Source | Refresh | Today |
|---|---|---|---|
| KPIs: billed, invoices, average, collected, open, issue to payment | `nd_flow_cube`, `nd_now` | B | $331.2K; 306; $1,082; $318.4K; $56.6K; 3.1 h |
| Billed by hour, stacked by facility | `nd_flow_cube` | B | $8.7K to $18.1K an hour |
| Billed by payer (filter) | `nd_flow_cube` | B | Kaiser Permanente $61.9K |
| How the bill builds up, waterfall | `nd_charge_mix` | C | Room $119.2K, then 5% tax |
| Average invoice by department (filter) | `nd_flow_cube` | B | Neurosurgery $1,586 |

### 4.6 Terminology intelligence

| Visual | Source | Refresh | Today |
|---|---|---|---|
| KPIs: published, read by an engine, uses, waiting, retired, findings | `nd_terminology` | C | 24; 20 of 24; 54; 205; 4; 0 |
| Value sets ranked by engine reads | `value_set_reads` | C | CT Abdomen and Pelvis 973 |
| Configured uses by kind | `value_set_uses.use_type` | C | Chart chip 9, 13 kinds |
| Authoring pipeline by stage | `vsac_authoring_packets.status` | C | 57 active, 31 withdrawn |
| Requests by status | `terminology_requests.status` | C | 205 awaiting a steward |
| Published, never read | anti-join of sets and reads | C | 4 sets |

Read tracking began on 11 December. "Never read" can mean "not tracked": rule 1 names Penicillin Class Drugs in its alerts, yet the set shows no reads. Fix that before anyone retires a set on this evidence. Each row links to `?tab=dictionary&subtab=library`, or to `subtab=autoterm&packet=<slug>` for a packet.

### 4.7 Facility compare

Pick a facility. Nine measures show its position between the lowest and highest facility, with the network average marked. Beside it, a scatter of occupancy against past-target share. Below, five census sparklines. The table view gives all five side by side. Source: `nd_now` and `nd_flow_cube`, already loaded.

## 5. Interactions

- **Filter bar** (sticky, one row): time window, facility multi-select, department, payer. A custom range opens with snapshots. Visit type (new or recall) comes from `admission_source`; there is no inpatient or outpatient column, so a true patient class filter needs new data.
- **Cross-filter:** click a bar, heatmap row or table row to filter every visual that carries that dimension. The clicked chart keeps all its bars and dims the rest. Click again to clear.
- **Drill through:** the Patients button opens a side panel for the current filters. Each row links to `/patient/$mrn`. It is limited to 50 rows a page and is the only call that returns patient identity.
- **Links that keep state:** filters live in the URL (`page`, `fac`, `win`, `dept`, `payer`), added to `parseSystemAdminSearch`, which already drops unknown values safely.
- **Saved views:** three presets plus the reader's own, in localStorage.
- **Export:** CSV per visual and per page, PNG per visual (SVG drawn to a canvas, no library), PDF through the print stylesheet.
- **Wall display:** full screen, larger text, no controls, a new page every 15 seconds, Escape to leave. It should also hold a screen wake lock.
- **Keyboard:** 1 to 7 change page; bars and rows take focus and respond to Enter.
- **States:** the first load shows card-shaped placeholders. A refresh keeps the old chart until new data arrives. An error keeps the last good data and shows its age. Empty results say which filter to relax.

## 6. Data layer

### 6.1 Shape

```
Postgres functions (nd_*)  ->  one server function per call, cached 10 s at the edge
                           ->  React Query (stale-while-revalidate)
                           ->  pure selectors apply filters  ->  charts
```

`QueryClientProvider` is already mounted in `__root.tsx`, though no component uses `useQuery` yet. Server functions follow `src/lib/auto-api.functions.ts` (`createServerFn` with `readPublishableKey`). That key runs as `anon`, which has a **3-second statement timeout**, so every function must stay well inside it.

### 6.2 Functions

All are `STABLE`, `SECURITY INVOKER` and return `jsonb`, except `nd_history`, which needs `SECURITY DEFINER` because `retired_mrns` has no `anon` read policy. `nd_now`, the flow cube and the snapshot body were run as plain SELECTs against live data.

| Function | Returns | Measured |
|---|---|---|
| `nd_now()` | beds, census by facility and department, past target, open receivables, open alerts | ran correctly, 10 KB, not timed |
| `nd_flow_cube(hours)` | hour, facility, department, payer with admissions, recalls, discharges, stay, billed, R69 | 29 ms, about 545 rows, 105 KB before compression |
| `nd_census_series(hours)` | hour, facility, census | not timed |
| `nd_quality_cube(hours)` | alerts by rule, suggestions, cohorts, R69 | not timed |
| `nd_orders_cube(hours)` | orders by hour, facility, kind; flags; top lists | not timed |
| `nd_charge_mix(hours)` | charge category totals | not timed |
| `nd_terminology()` | everything on the terminology page | not timed |
| `nd_history(from, to, grain)` | snapshot rows, hour or day | after phase 1 |
| `nd_patients(filters, limit, offset)` | drill-through rows | not timed |

```sql
create or replace function public.nd_flow_cube(p_hours int default 24)
returns jsonb language sql stable set search_path = public as $$
  with b as (select now() - make_interval(hours => least(greatest(p_hours,1),28)) f),
  adm as (
    select floor(extract(epoch from now()-admission_time)/3600)::int h, facility_name fac,
           coalesce(assigned_department,'Not recorded') dept, insurance_provider payer,
           count(*) adm, count(*) filter (where admission_source='recall') recall
    from patients, b where admission_time >= f group by 1,2,3,4),
  dis as (
    select floor(extract(epoch from now()-p.discharge_time)/3600)::int h, p.facility_name fac,
           coalesce(p.assigned_department,'Not recorded') dept, p.insurance_provider payer,
           count(*) dis, sum(extract(epoch from p.discharge_time-p.admission_time))/3600 los_sum,
           sum(i.total) billed, count(i.id) inv,
           count(*) filter (where i.primary_diagnosis_icd10='R69') r69
    from b join patients p on p.discharge_time >= b.f
    left join fhir_invoices i on i.mrn = p.mrn and i.discharged_at = p.discharge_time
    group by 1,2,3,4)
  select jsonb_build_object('as_of', now(), 'rows', coalesce(jsonb_agg(to_jsonb(x)),'[]'))
  from (select * from adm full join dis using (h,fac,dept,payer)) x $$;

create or replace function public.nd_now() returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object('as_of', now(),
   'beds', (select jsonb_agg(x) from (select facility_name fac, count(*) total,
      count(*) filter (where status='Occupied') occupied,
      count(*) filter (where status not in ('Occupied','Available')) turnover
      from bed_management group by 1) x),
   'census', (select jsonb_agg(x) from (select facility_name fac,
      coalesce(assigned_department,'Not recorded') dept, insurance_provider payer,
      floor(extract(epoch from now()-admission_time)/3600)::int hrs,
      count(*) n, count(*) filter (where target_discharge_at < now()) late
      from patients where status='Admitted' group by 1,2,3,4) x),
   'ar', (select jsonb_agg(x) from (select facility_name fac, count(*) n, sum(total) amt
      from fhir_invoices where status='issued' group by 1) x),
   'alerts_open', (select jsonb_agg(x) from (select facility_name fac, count(*) n
      from clinical_safety_alerts where status='Pending Review' group by 1) x)) $$;

-- nd_census_series: who was in a bed at each hour mark (complete for about 28 hours)
select h, f.facility_name, count(p.mrn) census
from generate_series(0,28) h cross join facility_profiles f
left join patients p on p.facility_name = f.facility_name
 and p.admission_time <= now() - make_interval(hours => h)
 and (p.discharge_time is null or p.discharge_time > now() - make_interval(hours => h))
where f.enabled group by 1,2;

-- nd_quality_cube, alert part
select facility_name, rule_id, floor(extract(epoch from now()-created_at)/3600)::int h, count(*)
from clinical_safety_alerts where created_at >= now() - make_interval(hours => $1) group by 1,2,3;

-- nd_quality_cube, cohort part: one row per published SNOMED CT set
select v.name, count(distinct p.mrn)
from custom_value_sets v
cross join lateral (select e->>'code' code from jsonb_array_elements(v.codes) e) c
join patients p on p.status = 'Admitted' and (c.code = any(p.snomed_codes) or exists (
  select 1 from conditions x where x.mrn = p.mrn and x.clinical_status='active' and x.snomed_code = c.code))
where v.status = 'published' and v.vocabulary = 'SNOMED CT' group by 1;

-- nd_charge_mix
select c.category, sum(c.amount) from fhir_charge_items c join fhir_invoices i on i.id = c.invoice_id
where i.issued_at >= now() - make_interval(hours => $1) group by 1;

-- nd_terminology, adoption part
select v.name, v.published_at, coalesce(sum(r.read_count),0) reads, max(r.last_read_at) last_read
from custom_value_sets v left join value_set_reads r on r.value_set_id = v.id
where v.status = 'published' group by v.id;
```

`nd_orders_cube` is the same grouping over `medication_orders`, `lab_orders` and `radiology_orders`, plus counts of `lab_results.flag`. The terminology page also groups `value_set_uses`, `terminology_requests` and `vsac_authoring_packets` by kind or status.

Indexes: tables are small, so sequential scans are currently cheap. Add only these, and check them with `EXPLAIN`:

```sql
create index if not exists idx_patients_admission_time on patients (admission_time);
create index if not exists idx_patients_discharge_time on patients (discharge_time) where discharge_time is not null;
create index if not exists idx_fhir_invoices_issued_at on fhir_invoices (issued_at);
```

### 6.3 Durable history

```sql
create table public.network_metrics_hourly (
  bucket timestamptz not null, facility_name text not null,
  beds int, occupied int, turnover int, census int, overdue int, ar_open numeric, alerts_open int,  -- state at capture
  admissions int, recalls int, discharges int, los_hours_sum numeric, invoices int, billed numeric,
  collected numeric, unspecified_dx int, med_orders int, lab_orders int, lab_critical int,
  rad_orders int, alerts int,                                                                       -- totals for the hour
  captured_at timestamptz not null default now(),
  primary key (bucket, facility_name));

create table public.network_metrics_daily_dim (
  day date not null, facility_name text not null, dim text not null,   -- department | payer | alert_rule | charge_category
  key text not null, metric text not null, value numeric not null,
  primary key (day, facility_name, dim, key, metric));

select cron.schedule('network-metrics-hourly', '2 * * * *', $$select public.nd_capture_hour()$$);
select cron.schedule('network-metrics-daily',  '12 0 * * *', $$select public.nd_capture_day()$$);
```

- `nd_capture_hour()` fills the hour just ended, one row per facility. Its body, run as a SELECT, took 121 ms.
- It re-counts the previous three hours of totals with an upsert, so late rows are caught. State columns are written once.
- Minute 2 avoids the purge at minutes 7, 22, 37 and 52. Neither table goes in `data_retention_policies`, so the purge never touches them.
- Size: 120 rows a day hourly, about 44,000 a year. Daily detail is a few hundred rows a day.
- Backfill at launch: 28 hours of flow and census, plus daily patients completed from `retired_mrns` since 25 September.
- The 7-day window switches on after 7 days of capture and the 30-day window after 30. Deltas then compare with the same hours last week.

### 6.4 Live updates and load

| Data | Method |
|---|---|
| Beds, census, open alerts | poll `nd_now` every 15 s |
| Safety alerts | realtime on `clinical_safety_alerts` (already published, low volume) as a refresh signal, debounced 2 s |
| Everything else | poll at 60 s or 5 min |
| Hidden tab | polling stops; `useVisibilityRefetch` catches up |

I advise against subscribing to `patients`, `medication_orders` or `fhir_charge_items`: those changes send whole rows to every browser, and realtime polling already ranks among the project's larger database costs. `radiology_orders`, `cds_suggestions` and the value set tables are not in the realtime publication, and this plan does not need them there.

Budget: one page open means at most 4 `nd_now` calls and 3 cube calls a minute. With the 10-second edge cache, extra viewers add almost no database work. Targets: each function under 150 ms at the 95th percentile, under 30 KB per response after compression (drop null fields, or send arrays instead of objects), under 1% of database time. For comparison, today's tab sends up to 2,000 patient rows to every viewer every 30 seconds.

## 7. Visual design

The feel is clean, dense and calm: white cards, hairline borders, one navy for measures, colour only where it identifies a facility or a state.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--nd-bg`, `--nd-card` | `#f5f7fa`, `#ffffff` | `#0d121c`, `#161d2b` | page, card |
| `--nd-ink`, `--nd-ink-2` | `#131c2e`, `#56617a` | `#eaeef6`, `#a3aec3` | text |
| `--nd-mark` | `#35527c` | `#86a3d0` | single-series bars, heatmaps |
| Memorial | `#0d9488` | `#14a89a` | facility |
| City General | `#2f6fdb` | `#4f8ae8` | facility |
| St. Jude | `#d9822b` | `#d07a28` | facility |
| County | `#7c5cd6` | `#9580e8` | facility |
| Srik Clinic | `#c2427f` | `#d85c95` | facility |
| Good, watch, act | app `--success`, `--warning`, `--critical` | same tokens | always with an icon and a word |

- The facility palette passed an automated check for colour-blind separation in stack order, in both modes. St. Jude orange is just under 3:1 on white (2.93), so values are also labelled or in the table view.
- **Theme mapping:** tokens live under `.nd-root` in `styles.css` and are exposed through `@theme inline`. The app has `.dark` tokens but no switch, and older screens use fixed `slate` colours. So dark mode applies to the dashboard root only. Radix popovers and dialogs need their portal container set to that root, or they will open light.
- **Type:** Inter, 13 px body, 25 px KPI, one 56 px headline per page. Tabular figures in tables and axes only.
- **The app's Inter file is broken.** The URL in `styles.css` returns 404, so users currently see a fallback font unless Inter is installed. The mockup embeds Inter. Phase 1 should self-host it.
- **Spacing:** 12-column grid, 12 px gaps, 16 px card padding, 8 px corners, no shadows except on overlays.
- **Charts:** hairline solid grid, 2 px gaps in stacks, dashed line only for a limit, one axis, no pie charts.
- **Numbers:** 1,284; $331.0K; $1.10M; 6.5 hours; percentages without decimals. Change shows an arrow and its comparison period, and is hidden when the earlier period has fewer than 10 records.
- **Icons:** `lucide-react`, 15 px, buttons and status only.
- **Motion:** 150 ms fades, no chart entrance animation, off under reduced motion.
- **Print:** A4 landscape, controls hidden, cards not split, light theme.
- **Layout:** the analytics tab sits in `max-w-6xl` (1,152 px). The dashboard needs full width up to 1,680 px, so that wrapper changes for this tab only.

## 8. Components

```
src/components/network-dashboard/
  NetworkDashboard.tsx        shell: tabs, filters, theme, wall display
  pages/                      Executive, Flow, Quality, Orders, Revenue, Terminology, Compare
  charts/                     StackedArea, StackedColumns, RankedBars, InOutColumns, Waterfall, Scatter (Recharts)
                              Heatmap, BedBoard, RangeStrip, Sparkline (small SVG components)
  ChartCard.tsx  KpiCard.tsx  FilterBar.tsx  AttentionList.tsx  PatientDrawer.tsx  ViewsMenu.tsx
  store.ts                    filters and cross-filter (useReducer and context, synced to the URL)
  selectors.ts                pure: cube + filters -> chart data
  thresholds.ts  format.ts  tokens.ts  export.ts
src/hooks/useNetworkData.ts   React Query hooks and refresh classes
src/lib/network-dashboard.functions.ts   server functions with edge cache
```

- The existing `KpiTile` states that it avoids sparklines on purpose, so `KpiCard` is separate and `KpiTile` stays as it is.
- `AnalyticsPage` also serves `/analytics`. Both should render the new dashboard. Cohort Query (`PopulationHealth`) and the live admissions feed move below it in a "Tools" section, so nothing is lost.
- The dashboard is lazy-loaded, so System Admin does not get heavier.

**Performance budget:** under 150 KB of compressed script for the lazy chunk including Recharts; first content within 1.5 s on a warm cache; a cross-filter click redraws within 50 ms; no layout shift on refresh.

**Tests:**
- vitest: selectors (filter combinations, empty results, totals matching across charts), formatters, thresholds, URL parsing.
- PGlite: each `nd_*` function and the capture job against the real migration, the pattern in `vsac-authoring-packets.db.test.ts`. Include a purge-then-read case.
- Playwright: screenshots of 7 pages in light and dark at 1440 and 390 px with fixed data; cross-filter, drawer, saved view and keyboard flows. Playwright is not in `package.json` and CI runs only typecheck and build, so both need adding.

**Accessibility checklist:** table view for every chart; focus visible on every control; Enter and Space work on marks; tooltips open on focus; text contrast 4.5:1; state never by colour alone; tabs use proper roles; no automatic page change outside wall display; usable at 200% zoom and 390 px.

## 9. Rollout

| Phase | Ships | Done when |
|---|---|---|
| 1. Foundation | Snapshot tables and jobs, `nd_now`, `nd_flow_cube`, `nd_census_series`, `nd_patients`, shell, filters, themes, Executive overview, Capacity and flow, self-hosted Inter | numbers match direct SQL; snapshots fill for 24 hours |
| 2. Depth | Quality, Orders, Revenue, Terminology, Facility compare, table views, CSV | all seven pages live; the old KPI cards removed |
| 3. Polish and history | Saved views, PNG and PDF, wall display, custom range, 7 and 30-day windows, realtime alert signal, screenshot tests | 30-day trends render from snapshots |

**Effort:** about an hour of Claude working time per phase, three hours in all, covering code, tests, screenshots and checks against live data. This is an estimate, not a measurement. Your review of each phase and the deploys are on top. The 7 and 30-day views also need that much calendar time after phase 1.

## 10. Risks

| Risk | Response |
|---|---|
| History starts only when capture ships | Ship the snapshot job first, even ahead of the interface |
| Old rows read as a trend | Functions cap the window at 28 hours; longer ranges read snapshots only |
| Simulator changes shift the numbers (completed patients fell from about 330 to 250 a day in mid-November) | Allow dated notes on trend lines |
| Extra load on a small database | Edge cache, polling limits, no broad realtime |
| Cohort sizes depend on value set content (two atrial fibrillation sets both match 11 patients) | Name the value set in the tooltip; merge duplicates in the library |
| Shared database: other apps use the same tables | Only additive changes: new tables, functions and indexes |

## 11. Questions for the owner

1. May the hourly snapshot job ship first, on its own? Each day of delay is a day of history lost. I recommend yes.
2. Should the new dashboard replace the current cards and chart, with Cohort Query and the live feed kept below? I recommend yes. The alternative is a second tab.
3. Are "past target" above 80% and occupancy at 95% the right "Act now" limits? With these, three of five facilities are flagged today.
4. A `powerbi_reader` database role exists with read access to five tables. Is a real Power BI report in use? If so, it should read the snapshot table too, so both show the same numbers.
5. Which time zone should wall displays use? The mockup uses UTC.
6. Should vitals simulation be switched back on? Without it there is no deterioration view.

## 12. Mockup: real and illustrative

Real, from the live snapshot: every KPI, chart and table. Cross-filtering recalculates from one anonymous token per admission, inpatient, discharge and alert, with no names or MRNs.

Rounded: invoice amounts are held to the nearest $10, so filtered totals can differ by a few dollars ($331,040 in the mockup, $331,197 in the database).

Illustrative: which bed tile is free, and the "Live" indicator (the file is frozen). The 7 and 30-day buttons are disabled because that history does not exist yet. PNG export and the custom range are planned but not in the mockup.

Queries ran a few minutes apart on a live system, so related counts can differ by one or two (308 admissions here, 309 in an earlier query).
