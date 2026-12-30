import { supabase } from "@/integrations/supabase/client";
import { crosswalkWithFallback } from "@/lib/local-crosswalk";

/** The code systems a code can be mapped between. */
export const VOCABS = [
  { label: "SNOMED CT", uri: "http://snomed.info/sct" },
  { label: "ICD-10-CM", uri: "http://hl7.org/fhir/sid/icd-10-cm" },
  { label: "LOINC", uri: "http://loinc.org" },
  { label: "RxNorm", uri: "http://www.nlm.nih.gov/research/umls/rxnorm" },
  { label: "CPT", uri: "http://www.ama-assn.org/go/cpt" },
];

const VOCAB_TO_SAB: Record<string, string> = {
  "SNOMED CT": "SNOMEDCT_US",
  "ICD-10-CM": "ICD10CM",
  LOINC: "LNC",
  RxNorm: "RXNORM",
  CPT: "CPT",
};
export const vocabToSab = (v: string) => VOCAB_TO_SAB[v] ?? v;

/** Common mappings, kept here so that they can be looked up without a search. */
export const REFERENCE_CROSSWALKS = [
  {
    src: "22298006",
    srcName: "Myocardial infarction",
    srcVocab: "SNOMED CT",
    cui: "C0027051",
    tgt: "I21.9",
    tgtName: "Acute myocardial infarction, unspecified",
    tgtVocab: "ICD-10-CM",
    map: "Equivalent",
  },
  {
    src: "233604007",
    srcName: "Pneumonia",
    srcVocab: "SNOMED CT",
    cui: "C0032285",
    tgt: "J18.9",
    tgtName: "Pneumonia, unspecified",
    tgtVocab: "ICD-10-CM",
    map: "Equivalent",
  },
  {
    src: "59282003",
    srcName: "Pulmonary embolism",
    srcVocab: "SNOMED CT",
    cui: "C0034065",
    tgt: "I26.99",
    tgtName: "Other pulmonary embolism without acute cor pulmonale",
    tgtVocab: "ICD-10-CM",
    map: "Equivalent",
  },
  {
    src: "718-7",
    srcName: "Hemoglobin",
    srcVocab: "LOINC",
    cui: "C0019029",
    tgt: "85018",
    tgtName: "Hemoglobin, blood test",
    tgtVocab: "CPT",
    map: "Equivalent",
  },
  {
    src: "38341003",
    srcName: "Hypertension",
    srcVocab: "SNOMED CT",
    cui: "C0020538",
    tgt: "I10",
    tgtName: "Essential hypertension",
    tgtVocab: "ICD-10-CM",
    map: "Equivalent",
  },
  {
    src: "84757009",
    srcName: "Epilepsy",
    srcVocab: "SNOMED CT",
    cui: "C0014544",
    tgt: "G40.909",
    tgtName: "Epilepsy, unspecified",
    tgtVocab: "ICD-10-CM",
    map: "Broader",
  },
  {
    src: "44054006",
    srcName: "Type 2 diabetes",
    srcVocab: "SNOMED CT",
    cui: "C0011860",
    tgt: "E11.9",
    tgtName: "Type 2 diabetes without complications",
    tgtVocab: "ICD-10-CM",
    map: "Equivalent",
  },
  {
    src: "422504002",
    srcName: "Acute ischemic stroke",
    srcVocab: "SNOMED CT",
    cui: "C0948008",
    tgt: "I63.9",
    tgtName: "Cerebral infarction, unspecified",
    tgtVocab: "ICD-10-CM",
    map: "Wider",
  },
  {
    src: "13645005",
    srcName: "COPD",
    srcVocab: "SNOMED CT",
    cui: "C0024117",
    tgt: "J44.9",
    tgtName: "Chronic obstructive pulmonary disease, unspecified",
    tgtVocab: "ICD-10-CM",
    map: "Equivalent",
  },
  {
    src: "84114007",
    srcName: "Heart failure",
    srcVocab: "SNOMED CT",
    cui: "C0018802",
    tgt: "I50.9",
    tgtName: "Heart failure, unspecified",
    tgtVocab: "ICD-10-CM",
    map: "Equivalent",
  },
];

/** UMLS first, then the local map. */
export const askCrosswalk = (from: string, code: string, to: string) =>
  crosswalkWithFallback(
    () =>
      supabase.functions.invoke("umls-proxy", {
        body: {
          action: "crosswalk",
          params: { fromSab: vocabToSab(from), fromCode: code, toSab: vocabToSab(to) },
        },
      }),
    from,
    code,
    to,
  );
