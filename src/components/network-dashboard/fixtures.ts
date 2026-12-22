/**
 * Test and screenshot data: a frozen, anonymous copy of the live network on 21 Dec 2026, 22:33 UTC, taken from the
 * approved mockup. One token per admission, inpatient and discharge; no names, no MRNs. Invoice amounts are rounded
 * to $10. Which discharges carry R69 is not in the tokens, so the known count per facility is spread evenly.
 * Not imported by the app.
 */
import type { CensusSeries, CompletedDays, FlowCube, FlowRow, NowData } from "./selectors";

const AS_OF = "2026-12-21T22:33:00.000Z";
const NAME: Record<string, string> = {
  M: "Memorial Hospital",
  C: "City General Infirmary",
  J: "St. Jude Medical Center",
  P: "County Health Pavilion",
  S: "Srik Health Clinic",
};
const DEPT: Record<string, string> = {
  a: "Cardiology",
  b: "Pulmonology",
  c: "Oncology",
  d: "Family Medicine",
  e: "Orthopedic Surgery",
  f: "Neurology",
  g: "Gastroenterology",
  h: "Emergency",
  i: "Endocrinology",
  j: "General Surgery",
  k: "Intensive Care",
  l: "Neurosurgery",
  m: "Traumatology",
  z: "Not recorded",
};
const PAYER = [
  "Aetna",
  "Blue Cross Blue Shield",
  "Cigna",
  "Humana",
  "Kaiser Permanente",
  "Medicaid",
  "Medicare",
  "UnitedHealthcare",
];

/** department, payer, hours ago (a = 0), recall flag */
const ADM: Record<string, string> = {
  C: "a3ar l0ar a1br d6b- a5br a7b- a3c- a1c- a6c- a0c- a4c- f6d- m1d- a6e- f0e- a4e- a0e- b1g- b7g- a6g- a3h- a5h- a5hr f5i- a4i- l0ir z3jr z3j- a0k- a7l- z5l- z5l- h4l- z2l- a3mr i4m- z3m- z6m- z7n- z7n- a7o- z4or z7or z6o- a4p- z4p- z5qr a0r- a1r- z0s- i2t- z4ur a2u- z0u- z5u- z6v- z7v- h6v- a6v- z4vr a7v- z4w- b4w- z2w- a4x-",
  J: "g0a- c0a- c7a- c5c- m1c- c1d- c3e- m7e- c2e- c7f- c6f- c0g- l7gr c4gr c4hr l5hr l4hr c5i- c4i- z6j- c2j- c5j- z0j- z3j- c7kr h2k- c3k- c4l- z3l- d1l- c6m- c1m- c7n- c3n- z6nr z5o- c3o- c4q- z6q- c4rr z2r- z2r- f4s- z0s- z7s- c3t- c7u- z1u- z5v- c1vr c5wr c3wr g0w- c1w- c7x- d4x- z3xr",
  M: "h1a- f4a- d2a- l3ar h0b- a6b- l4br h1b- f7b- f1b- l3cr a4c- d5e- i3e- i5fr h6f- g6fr g5f- a1g- d3g- l1ir f0i- d2i- z5i- a0j- g4j- z7j- z1kr z7k- d4m- z7m- z2m- z2n- z0nr z5o- f4o- d3p- g7qr b6qr z6q- d3q- i1rr z6s- z1s- d7s- z1t- z2t- z1t- z1u- d5u- h0ur z2vr b4w- a1xr h0xr",
  P: "g3a- b4b- b4c- b6c- k4d- b4d- b5e- b3e- b0e- b4f- b2fr h2f- m1f- l0fr k3f- b1fr b7f- b4g- b4g- b4gr a5h- b4i- z3j- z6j- z3k- z7k- z5k- z1kr z3l- b2l- z0mr k3nr z4n- z5n- b5p- b3pr b7q- b5q- k5q- b4r- z2rr z2r- z6r- z2s- b0s- z4s- k3tr z0t- b6t- z3t- b0ur z4ur z7u- z6u- b4wr z5w- z2w- z7xr b3x- z6x- b1x-",
  S: "i5a- f3a- l7ar d7b- e5b- e3b- j6c- m3c- e5c- e7c- b3d- e7dr e2dr g2d- b1e- e1fr j3g- e7g- e6gr e5g- e0h- e4h- i2h- j4i- e7i- j6i- e3j- z5j- e7k- j1kr z4lr z4lr z4mr z3m- z3m- z0m- z6m- z2n- m5n- e4o- e4o- z2o- z5o- z4o- z1pr e6pr z5qr z0qr d1rr e4r- z3sr z4s- j5s- z6t- d0t- z5tr e2tr z7u- e6u- z6v- e5v- z2v- z3v- z5v- z6w- z1w- z1w- j5xr z1x- z1x-",
};
/** department, payer, whole hours in bed, "!" = past target */
const CEN: Record<string, string> = {
  C: "a30 l00 a11 d61 a51 a71 a32 a12! a62 a02! a42! f63! m13! a64! f04! a44! a04! b16! a66!",
  J: "g00 c00 c70 c52 m12! c13! c34! m74! c24! c75! c65! c06!",
  M: "h10 f40 d20 l30 h01 a61 l41 h11 f71 f11 l32 a42! d54! i34! i55! h65! g65! g55! a16!",
  P: "g30 b41 b42! b62! k43! b43! b54! b34! b04! b45! b25! h25! m15! l05! k35! b15! b75!",
  S: "i50 f30 l70 d71 e51 e31 j62! e52 m32 e72 b33! e73! e23! g23! b14! e15! j36! e66!",
};
/** department, payer, hours ago, invoice in $10, "/" stay in tenths of an hour */
const DIS: Record<string, string> = {
  C: "b7a138/64 a3a143/69 a5b138/63 a5b163/65 a4b130/68 f5b164/67 l0c166/67 z3c108/72 z3d95/62 a0d112/64 z5e108/69 a7e165/66 z2f110/67 h4f131/64 z5f69/58 a3g58/60 i4g111/62 z3g67/59 z6g104/64 z7g112/66 z7g104/64 a7h135/67 z4h95/65 z7i95/62 z6i108/63 z4i113/67 a4j130/62 z5j95/70 a0k113/71 a1k135/72 z0m108/67 a2m175/78 i2n115/69 z4n95/72 z5n112/74 z6n113/74 z0n104/69 h6n127/74 z7o110/67 a6o135/69 z4o95/70 a7o113/72 z4q110/67 z2q113/64 b4q131/63 a4r130/63 a7r130/64 a7s131/61 z2t113/61 z3u76/57 d5u73/59 z7u106/61 z7v95/62 a6v118/60 z2v76/57 z3v106/62 z4v113/63 a3v139/63 a2w110/64 z6w70/58 z1w58/55 z7w95/65 a3x134/67 a1x58/57",
  J: "l7a166/62 c4a180/62 c4a180/62 l5b166/64 l4b129/59 c5c110/64 c2c106/69 c4c106/67 z6c107/66 z0c107/69 z3d104/67 c5d106/62 h2d127/70 c7d150/63 c3e127/61 z3f107/64 c6f106/68 c4f67/59 d1g76/59 c1g174/63 c3g127/66 c7h189/61 z6h95/67 z5h108/71 c3h108/70 c4j106/69 z6j109/72 c4k95/72 z2k104/74 f4k161/73 z0l108/72 z2l107/69 c3l106/77 z7m106/69 c7n189/74 z1n104/69 c1o95/72 z5p110/64 c5p95/67 c1p106/70 c3q58/60 g0q106/61 c7q106/67 d4r109/62 z3r106/64 z3s58/55 z3s111/64 z3t107/64 c5t106/63 z7t106/64 z1v68/57 z1w106/62 h4x58/55",
  M: "d3a115/64 d2b176/69 l1b166/65 f0c161/64 z5c108/64 g4c176/73 z7c104/72 a0c134/63 z7e108/67 z1e95/63 d4f131/68 z7g107/63 z2g72/59 z0h95/65 z2h109/64 z5h113/68 f4h164/68 d3i111/66 b6j95/67 g7j162/67 z6j109/67 d3k135/69 i1k95/70 z6k107/77 z1k107/74 d7l130/68 z2m106/72 z1m107/67 z1m108/72 h0n95/72 z1n108/69 d5n109/67 z2o95/70 b4q135/62 a1r95/62 h0s58/57 z5s95/62 z7s58/57 b7s131/64 z6s72/57 z3t72/57 z4t104/67 z4t71/57 f2t108/58 z1u95/62 d0u109/62 f4u127/59 z2u67/52 z4u123/62 g7u69/59 d4v95/63 i5v111/63 b7w135/63 d6w106/64 z7x95/67 d0x113/64",
  P: "b4a145/63 b4a151/65 b4a111/59 a5b140/67 b4c130/69 z3d106/62 z6d108/64 z3d104/67 z7d108/69 z5e117/64 z3e108/67 z1e58/60 b2f131/63 z0g95/62 k3g95/65 z5g108/67 z4h120/64 b5i128/68 b3j118/69 b5j105/72 k5j131/74 b7j107/67 b4k130/74 z2k105/72 z2l95/64 z6l113/67 z2l105/69 b0l133/71 z4l108/69 k3l95/72 z0m114/72 b6m130/77 b0m95/75 z3m107/69 z4n95/72 z6n115/72 z7o108/67 z5p105/68 b4q95/62 b3r134/63 z2r69/59 z7r58/60 b1r135/62 b1r131/67 z6s69/57 z3s107/62 z4s95/62 b1t58/60 z7u105/64 z5u70/57 z2u106/64 i5v74/58 z7v95/64 d0v139/59 z1w95/64 b5w58/57 z5w119/64 h1x67/59 z2x108/67 z7x95/67 a4x130/64 b7x93/59 b4x95/65",
  S: "e7a108/62 e5a133/68 e4a104/67 e0a133/63 i2b111/62 j4b172/69 j6b143/72 e7c107/64 e3d112/64 z5d95/62 e7e70/59 z4e95/67 z4f95/65 j1f58/59 z4f95/67 z3f108/67 z3f104/64 z0f105/67 z6g113/62 z2h109/64 e4h109/71 m5h106/64 e4i58/59 z4i107/64 z5i95/62 z2i58/59 z1j95/62 e6j95/64 z5j95/64 z0k95/69 d1k95/67 e4l138/68 z4l110/74 z3l95/67 z6m110/72 j5m143/67 z5m95/72 d0m109/69 e2m95/70 z7n95/72 e6o133/66 z6o111/67 z2o95/69 z3p106/69 e5p129/64 z6p104/71 z5p110/67 z1p95/69 z1q108/63 j5r58/60 z1r107/63 z1s72/57 z2s95/62 z7s95/62 j3t72/59 e5t95/58 e7t108/64 z0t108/61 z2t95/62 z6u72/57 z1v104/62 e3v107/60 d1v73/57 z1w108/62 e1w58/59 e7w95/64 e6w129/62 e3x95/67 z1x71/59 z0x58/60",
};
const BEDS: Record<string, [number, number, number]> = {
  M: [20, 19, 0],
  C: [20, 19, 1],
  J: [20, 12, 0],
  P: [20, 17, 0],
  S: [20, 18, 1],
};
const R69: Record<string, number> = { M: 20, C: 39, J: 31, P: 35, S: 48 };
const AR: Record<string, [number, number]> = {
  M: [8, 11419],
  C: [8, 11499],
  J: [11, 14613],
  P: [7, 8921],
  S: [8, 10114],
};
const ALERTS: Record<string, [number, number]> = {
  M: [1, 29],
  C: [0, 15],
  J: [0, 3],
  P: [0, 9],
  S: [0, 6],
};
const BOOKED: Record<string, number> = { M: 13, C: 9, J: 10, P: 14, S: 20 };
const CENSUS: Record<string, number[]> = {
  M: [
    19, 16, 12, 15, 15, 15, 12, 12, 16, 13, 13, 15, 16, 16, 17, 16, 15, 12, 12, 14, 15, 18, 19, 20,
    19, 16, 15, 14, 13,
  ],
  C: [
    19, 19, 19, 16, 16, 14, 17, 20, 19, 19, 19, 20, 15, 13, 17, 17, 15, 17, 17, 17, 17, 16, 16, 17,
    18, 18, 19, 18, 19,
  ],
  J: [
    12, 12, 14, 17, 20, 18, 19, 18, 20, 18, 15, 15, 15, 14, 13, 12, 15, 16, 15, 14, 16, 14, 13, 10,
    8, 11, 10, 11, 14,
  ],
  P: [
    17, 19, 19, 18, 20, 20, 13, 13, 13, 13, 15, 13, 17, 20, 19, 20, 19, 17, 18, 18, 15, 14, 17, 17,
    19, 20, 20, 18, 20,
  ],
  S: [
    18, 19, 19, 16, 14, 15, 20, 17, 17, 18, 19, 19, 19, 20, 19, 17, 20, 19, 19, 19, 20, 19, 17, 18,
    18, 17, 18, 20, 17,
  ],
};
const RETIRED: [number, string][] = [
  [
    10,
    "766 671 333 332 341 336 335 333 327 336 337 333 330 322 326 321 330 328 330 330 338 333 329 317 335 332 334 322 319 335 329",
  ],
  [
    11,
    "331 334 328 334 338 330 334 329 340 333 339 328 322 257 241 268 256 269 254 246 255 255 261 253 233 239 229 241 224 290",
  ],
  [12, "102 109 263 252 260 255 257 247 250 252 252 297 245 251 253 258 251 249 226 206"],
];

const FAC = Object.keys(NAME);
const h = (c: string) => c.charCodeAt(0) - 97;

const rows = new Map<string, FlowRow>();
function add(row: FlowRow) {
  const key = [row.h, row.fac, row.dept, row.payer].join("|");
  const at = rows.get(key);
  if (!at) rows.set(key, { ...row });
  else
    for (const m of ["adm", "recall", "dis", "inv", "billed", "r69", "los_sum"] as const)
      if (row[m]) at[m] = (at[m] ?? 0) + row[m]!;
}
for (const f of FAC) {
  for (const t of ADM[f].split(" "))
    add({
      h: h(t[2]),
      fac: NAME[f],
      dept: DEPT[t[0]],
      payer: PAYER[+t[1]],
      adm: 1,
      ...(t[3] === "r" ? { recall: 1 } : {}),
    });
  DIS[f].split(" ").forEach((t, i, all) => {
    const [bill, stay] = t.slice(3).split("/").map(Number);
    add({
      h: h(t[2]),
      fac: NAME[f],
      dept: DEPT[t[0]],
      payer: PAYER[+t[1]],
      dis: 1,
      inv: 1,
      billed: bill * 10,
      los_sum: stay / 10,
      ...(Math.floor(((i + 1) * R69[f]) / all.length) > Math.floor((i * R69[f]) / all.length)
        ? { r69: 1 }
        : {}),
    });
  });
}
export const fixtureFlow: FlowCube = { as_of: AS_OF, rows: [...rows.values()] };

export const fixtureNow: NowData = {
  as_of: AS_OF,
  since: { alert: "2026-12-21T20:10:44.000Z" },
  beds: FAC.map((f) => ({
    fac: NAME[f],
    total: BEDS[f][0],
    occupied: BEDS[f][1],
    turnover: BEDS[f][2],
  })),
  census: FAC.flatMap((f) =>
    CEN[f].split(" ").map((t) => ({
      fac: NAME[f],
      dept: DEPT[t[0]],
      payer: PAYER[+t[1]],
      hrs: parseInt(t.slice(2)),
      n: 1,
      late: t.endsWith("!") ? 1 : 0,
    })),
  ),
  ar: FAC.map((f) => ({ fac: NAME[f], n: AR[f][0], amt: AR[f][1] })),
  alerts: FAC.map((f) => ({ fac: NAME[f], open: ALERTS[f][0], raised_24h: ALERTS[f][1] })),
  booked_24h: FAC.map((f) => ({ fac: NAME[f], n: BOOKED[f] })),
};

export const fixtureCensus: CensusSeries = {
  as_of: AS_OF,
  series: FAC.map((f) => ({ fac: NAME[f], n: CENSUS[f] })),
};

export const fixtureCompleted: CompletedDays = {
  as_of: AS_OF,
  days: RETIRED.flatMap(([m, s]) =>
    s
      .split(" ")
      .map((n, i) => ({ day: `2026-${m}-${String(i + 1).padStart(2, "0")}`, n: Number(n) })),
  ),
};
