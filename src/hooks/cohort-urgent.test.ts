import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
import { cohortIsUrgent } from "@/hooks/useCohortCounts";

describe("cohort tile colour", () => {
  it("is red only for high-acuity patients who are really there", () => {
    expect(cohortIsUrgent("high-acuity", 2)).toBe(true);
    expect(cohortIsUrgent("high-acuity", 0)).toBe(false);
    expect(cohortIsUrgent("high-acuity", null)).toBe(false);
    expect(cohortIsUrgent("heart-failure", 5)).toBe(false);
  });
});
