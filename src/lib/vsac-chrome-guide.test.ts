import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHROME_RULES, CHROME_STEPS, chromePrompt } from "./vsac-chrome-guide";

const doc = readFileSync(`${process.cwd()}/docs/vsac-authoring-with-claude-in-chrome.md`, "utf8");

describe("Claude in Chrome guidance", () => {
  it("has 6-8 steps", () => {
    expect(CHROME_STEPS.length).toBeGreaterThanOrEqual(6);
    expect(CHROME_STEPS.length).toBeLessThanOrEqual(8);
  });

  it("states every required safety rule explicitly", () => {
    const rules = CHROME_RULES.join("\n").toLowerCase();
    expect(rules).toContain("read the packet from this page only");
    expect(rules).toContain("exactly as listed");
    expect(rules).toContain("never add a code");
    expect(rules).toContain("unverified_codes");
    expect(rules).toContain("confirm in vsac");
    expect(rules).toContain("every clinical question");
    expect(rules).toContain("submit, publish or steward");
    expect(rules).toContain("human's identity");
    expect(rules).toContain("report the assigned oid");
  });

  it("is mirrored word for word in the docs file", () => {
    for (const line of [...CHROME_STEPS, ...CHROME_RULES]) expect(doc).toContain(line);
  });

  it("builds a paste-ready prompt containing the URL, every step and every rule", () => {
    const prompt = chromePrompt("https://example.test/system-admin?packet=nsaids");
    expect(prompt).toContain("https://example.test/system-admin?packet=nsaids");
    for (const line of [...CHROME_STEPS, ...CHROME_RULES]) expect(prompt).toContain(line);
    // the docs file carries the same prompt body (URL placeholder aside)
    const body = prompt.split("\n").slice(3).join("\n");
    expect(doc).toContain(body);
  });
});
