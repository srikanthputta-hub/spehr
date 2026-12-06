# Auto Terminologist as an independent product — design draft

Status: draft for the owner's review. Nothing in this document is built yet.
Owner's direction (2026-12-06): the Auto Terminologist should be an independent product that can be
integrated with any EHR platform and give output with as much accuracy as possible.

## 1. What the product is

A service that does what a corporate clinical terminologist does, for any EHR:

1. Works out which value sets the EHR needs, from what the EHR actually uses.
2. Checks whether an existing set already covers the need. Reuses it, upgrades it, or orders a new one. Never duplicates.
3. Builds the set from authoritative sources, with every code traced to its source and release.
4. Puts clinical judgment calls in front of a named human steward, with a recommendation.
5. Publishes the result in standard form and serves it to the EHR.

SPEHR becomes the first customer and the first adapter, not the product.

## 2. Where the current engine is tied to SPEHR

| Area | Today | Coupling |
|---|---|---|
| Storage | `vsac_authoring_packets`, `custom_value_sets`, `value_set_dependencies`, `terminology_decisions`, `audit_events` in SPEHR's Supabase | Tables live beside the clinical data |
| Demand | `terminology_requests`, `terminology_request_evidence` (MRNs), proactive sweep over SPEHR patients | SPEHR schema and patient rows |
| Allergen rules | `allergen-map.ts`, `allergen-class-definitions.ts`, Safety Alerts matching | Written for SPEHR's allergy coding |
| Consumers | Safety Alerts, admission coding, CPOE, ED cohorts; `value_set_dependencies` binding | Names of SPEHR features |
| Output | Import into SPEHR's Value Set Library by OID, human bind step | SPEHR's library |
| Publishing | VSAC Authoring Tool through a browser agent ("vs agent"), no write API | One destination, manual |
| Runtime | One edge function, pg_cron, lease table | Supabase |

Parts that are already product-shaped and should move as they are: the intake policy, concept-level coverage (`$subsumes`), triage (reuse / upgrade / new), the verification authorities, the guardrails (backlog cap, name rules, text-safety), and the clinical-question mechanism.

## 3. Architecture: a core with ports and adapters

```
            EHR side (per customer)                         Product side
 ┌───────────────────────────────┐        ┌──────────────────────────────────────────┐
 │ Demand adapter                │  FHIR  │ Intake API                               │
 │  FHIR Bulk $export / REST     ├───────►│  demand signals + named requests         │
 │  CSV / SQL read-only connector│        ├──────────────────────────────────────────┤
 │  SPEHR adapter (first)        │        │ Core engine (pure, no EHR code)          │
 └───────────────────────────────┘        │  intake → coverage → triage → build      │
                                          │  → verify → steward gate → publish       │
 ┌───────────────────────────────┐        ├──────────────────────────────────────────┤
 │ Terminology service           │  FHIR  │ Authorities (RxNav, SNOMED server, UMLS) │
 │  $expand $validate-code       │◄───────┤ Value-set repository (authoritative)     │
 │  $subsumes  ValueSet read     │        │ Steward app (questions, approvals)       │
 └───────────────────────────────┘        └──────────────────────────────────────────┘
        EHR calls the service                        optional: VSAC / other publishers
```

### 3.1 Core engine
- A plain library with no database or HTTP client of its own. It takes a `Store` and a set of `Authority` clients as arguments. Today those are inlined (`client.from("vsac_authoring_packets")`, `makeHttpEnv`).
- The state machine (draft → needs clinical decision → ready → authoring → published → imported → bound) and its transition rules move into the core unchanged.
- Cycle scheduling is the host's job (cron, queue, or serverless timer). The core exposes `runCycle(tenant)`.

### 3.2 Contracts (the part customers integrate against)

**Demand in.** A tenant sends *what the EHR uses*, never patient identity:

```
POST /v1/demand
{ "tenant": "...", "window": "2026-11-01/2026-11-30",
  "signals": [ { "kind": "condition", "system": "http://snomed.info/sct", "code": "38341003",
                 "display": "...", "patientCount": 57, "encounterCount": 80 }, ... ] }

POST /v1/requests            # a named, deliberate request
{ "need": "Sulfonamide antibacterial drug allergy", "consumer": "Allergy checking",
  "priority": "high", "seedCodes": [ ... ] }
```

Counts and codes only. The adapter aggregates inside the customer's environment, so patient identifiers never leave it.

**Value sets out.** Standard FHIR R4, served by the product's terminology service:
- `GET /ValueSet?url=…`, `GET /ValueSet/{id}`; a published set is immutable per version.
- `POST /ValueSet/$expand`, `$validate-code`, and `CodeSystem/$subsumes`.
- A set carries its provenance as extensions: source authority, source release, rule or member list, steward, decision log pointer.

**Steward events out.** Webhooks (or a polling feed) so the EHR or a ticketing system learns "a decision is waiting on a named person" and "set X version N published".

**Binding.** In SPEHR a human links a published set to the feature that waits for it (`value_set_dependencies`). In the product this becomes a *consumer registration*: the EHR registers a canonical name ("Sulfa Allergens") and receives a stable URL; binding is configuration on the EHR side, not an engine concern. Safety-critical binding stays a human step.

### 3.3 Storage
- One authoritative repository per tenant, with row-level isolation. Append-only decisions and audit tables carry over.
- Tenant-scoped config: which code systems are licensed, which authorities to use, thresholds for intake.
- SPEHR's existing tables become the SPEHR adapter's storage until it is migrated onto the product's repository.

### 3.4 Publishers
VSAC has no write API, so authoring there is manual through a browser agent. In the product:
- The repository is the source of truth and the FHIR service is the primary output.
- VSAC (and any other registry) is an optional **publisher** plug-in. Where the publisher is manual, the engine produces the same item pages it does now and tracks the status.
- A VSAC-published OID is just metadata on a set, so a tenant that never touches VSAC still works.

### 3.5 Steward app
The current dictionary screens (To author, Needs attention, item pages, clinical questions) become a standalone web app on the product's API. It owns identity for stewards: author and steward must be different people, recorded per decision.

## 4. Accuracy

The goal is a set whose every code can be defended. Principles:

1. **Authority decides, the model proposes.** A language model may suggest candidates or wording. Whether a code is active, which release it belongs to, and whether it is a descendant are answered only by the authority for its code system (RxNav, a SNOMED terminology server, UMLS sources). Nothing is invented; unknown means blocked, not guessed.
2. **Abstain and say why.** If the engine cannot tell, the packet is blocked with a one-sentence reason for a person. This is already the pattern ("Seed codes are unrelated to the need").
3. **Provenance on every code.** Source, release, check time, and the rule that admitted it. Sets are pinned to a release; a newer release produces a reviewable diff, never a silent change.
4. **Clinical judgment stays human.** Questions such as sulfasalazine, synthetic opioids and first-generation cephalosporins are asked, with a recommendation and a rationale, and the answer is recorded with the decider. The packet cannot advance with an open question.
5. **No duplicates.** Name-based coverage plus concept-level `$subsumes` coverage, and a rule that a rule-based set is changed only by a person.
6. **Safe text.** Whatever the downstream tool rejects (VSAC rejects some characters) is blocked at generation time, not discovered at entry.

### 4.1 Evaluation suite (new, and the main accuracy investment)

Accuracy is only claimed where it is measured.

| Suite | Question it answers | Metric |
|---|---|---|
| Golden sets | Does a built set match a reference set (VSAC and eCQM value sets for the same concept)? | precision, recall, per code system |
| Coverage | Does the engine reuse / upgrade / order correctly for a labelled list of needs? | triage accuracy, false-duplicate rate, missed-duplicate rate |
| Allergen classes | Does a class set contain what a clinician would include, and nothing else? | recall on must-have codes, precision on must-not-have codes |
| Verification | Do the verifiers agree with the authority on active / retired / unknown codes? | agreement rate |
| Regressions | Incidents turned into permanent cases | pass / fail |

The first regression cases already exist from this project:
- wrong or inactive allergen codes (iodine, tree nut, milk, bee venom, opioid);
- false "reuse" of Ischemic stroke through an ED cohort set;
- junk drug-allergy drafts built from ordered drugs;
- a generated name that VSAC rejected (middle dot);
- auto-upgrades of rule-based sets that already covered the concept (Chest pain, Atrial Fibrillation, Hypertension).

A release of the engine does not ship if a regression case fails or a golden-set metric drops. The suite runs against pinned authority snapshots so results are repeatable.

## 5. Multi-tenant and data protection
- Tenants are isolated by row-level security and separate encryption keys where the host supports it.
- The adapter runs in the customer's environment and sends aggregated counts and codes only. No MRNs, names or dates of birth leave it.
- The audit log records who or what decided each step, in a form a customer can export.
- Secrets (UMLS key, authority credentials) are per tenant or per product, never inside a request URL or a log (the engine already redacts the UMLS key).

## 6. Licensing — settle before selling

| Content | Issue |
|---|---|
| SNOMED CT | Affiliate licence by country; a hosted service must hold or pass through the right licence. |
| UMLS sources (ICD-10-CM, LOINC, MedDRA, HCPCS) | UMLS licence terms; MedDRA and CPT carry their own licences. |
| CPT | AMA licence. The product should reference CPT only for tenants who hold their own licence. |
| RxNorm, LOINC | Free, with terms. |
| VSAC | Licence and terms for any automated reading; no write API, so publishing stays manual. |

The tenant config lists which systems are licensed; the engine refuses to build or serve a set in a system the tenant has not licensed.

## 7. Phased plan

| Phase | Outcome | Done when |
|---|---|---|
| A. Evaluation first | Golden-set and regression suite running in CI against pinned authority snapshots | Today's behaviour is scored; fixes are measured |
| B. Core extraction | Engine takes `Store` and `Authority` ports; SPEHR adapter implements them; behaviour unchanged | All current tests pass against the ports; no `supabase` import in the core |
| C. Contracts | Demand API, ValueSet read, `$expand`, `$validate-code`, `$subsumes`, webhooks, consumer registration | SPEHR consumes sets through the FHIR service, not by import |
| D. Steward app | Standalone app on the API, identity-bound decisions | The vs-agent and attention-view flows run from it |
| E. Second EHR | One outside system integrated (a HAPI FHIR server or OpenMRS is the cheapest) | Demand in and a value set served, with no SPEHR code touched |
| F. Productise | Tenancy, licensing gates, audit export, deployment | A customer can onboard without engineering help |

Phase A starts now and runs alongside the rest, so each later phase can show it did not reduce accuracy.

## 8. Decisions needed from the owner

1. **First outside EHR** to design the adapter against (HAPI FHIR, OpenMRS, Epic sandbox, other).
2. **Hosting model:** one hosted service for all tenants, or deployable inside each customer's environment. This changes the data-protection design most.
3. **Publishing:** is VSAC a required destination, or is a FHIR terminology service enough for the first customers?
4. **Clinical sign-off:** who is the named steward for the allergen-class questions and the first golden sets.
5. **Licensing path** for SNOMED and UMLS content in a product setting.

## 9. What stays out of scope for now
- Authoring in VSAC without a person or browser agent (no API exists).
- Automated clinical judgment on class membership (the engine recommends; a person decides).
- Replacing the EHR's own terminology server where it already has one; the product complements it.
