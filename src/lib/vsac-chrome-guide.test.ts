import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AGENT_AUTHOR_NAME,
  CHROME_RULES,
  CHROME_STEPS,
  ENTRY_RULE_LINES,
  chromePrompt,
  intensionalRuleLines,
  revisionRuleLines,
} from "./vsac-chrome-guide";

const doc = readFileSync(`${process.cwd()}/docs/vsac-authoring-with-claude-in-chrome.md`, "utf8");
const everything = [...CHROME_STEPS, ...CHROME_RULES, ...ENTRY_RULE_LINES].join("\n").toLowerCase();

describe("Claude in Chrome guidance (verified-only board)", () => {
  it("is the short five-step flow", () => {
    expect(CHROME_STEPS).toHaveLength(5);
    expect(CHROME_STEPS[0].toLowerCase()).toContain("open an item from to author");
    expect(CHROME_STEPS[2]).toContain("NEVER submit or publish");
    expect(CHROME_STEPS[3]).toContain("Mark as authored");
    expect(CHROME_STEPS[3]).toContain(`"${AGENT_AUTHOR_NAME}"`);
    expect(CHROME_STEPS[4].toLowerCase()).toContain("next item");
  });

  it("has a four-line rule box", () => {
    expect(ENTRY_RULE_LINES).toHaveLength(4);
  });

  it("never tells the agent to verify, cross-check or stop at clinical questions", () => {
    expect(everything).not.toMatch(
      /\bverify\b|cross-check|double-check|confirm in vsac|reuse candidate/,
    );
    expect(everything).not.toContain("clinical question");
    expect(everything).not.toContain("report the assigned oid");
    // the one place "verif" may appear: nothing. Verification is not the agent's job.
    expect(everything).not.toContain("verif");
  });

  it("forbids submitting or publishing, and any change to the codes", () => {
    const rules = CHROME_RULES.join("\n");
    expect(rules).toContain("NEVER submit or publish");
    expect(rules).toContain("Never add, remove or change a code");
    expect(rules).toContain("Do not look anything up elsewhere");
  });

  it("is mirrored word for word in the docs file", () => {
    for (const line of [...CHROME_STEPS, ...CHROME_RULES, ...ENTRY_RULE_LINES]) {
      expect(doc).toContain(line);
    }
  });

  it("builds a paste-ready prompt containing the URL, every step and every rule", () => {
    const prompt = chromePrompt("https://example.test/system-admin?tab=dictionary&subtab=autoterm");
    expect(prompt).toContain("https://example.test/system-admin?tab=dictionary&subtab=autoterm");
    for (const line of [...CHROME_STEPS, ...CHROME_RULES]) expect(prompt).toContain(line);
    // the docs file carries the same prompt body (URL placeholder aside)
    const body = prompt.split("\n").slice(3).join("\n");
    expect(doc).toContain(body);
  });

  it('tells the agent what a "New version" item means, in the rules, the prompt and the docs', () => {
    const rule = CHROME_RULES.find((r) => r.includes("New version"));
    expect(rule).toBeDefined();
    expect(rule).toContain("open the existing value set named on the page");
    expect(rule).toContain("create a new version of it");
    expect(rule).toContain("keep every existing code");
    expect(rule).toContain("Never create a second value set with the same name");
    const prompt = chromePrompt("https://example.test/board");
    expect(prompt).toContain(rule!);
    expect(doc).toContain(rule!);
  });

  it("the revision rule box is mirrored in the docs", () => {
    for (const line of revisionRuleLines({ name: "<name>", oid: "<oid>" })) {
      expect(doc).toContain(line);
    }
  });

  it("the rule-based (intensional) rule box is four lines, mirrored in the docs, and never mentions verifying", () => {
    const lines = intensionalRuleLines();
    expect(lines).toHaveLength(4);
    for (const line of lines) expect(doc).toContain(line);
    expect(lines.join("\n").toLowerCase()).not.toContain("verif");
    const rule = CHROME_RULES.find((r) => r.includes('"Rule"'));
    expect(rule).toBeDefined();
    expect(rule).toContain("Intensional definition");
    expect(rule).toContain("Do not add individual codes");
    expect(chromePrompt("https://example.test/board")).toContain(rule!);
    expect(doc).toContain(rule!);
  });
});
