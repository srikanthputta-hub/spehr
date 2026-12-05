import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AGENT_AUTHOR_NAME,
  AGENT_CALL_NAME,
  CHROME_RULES,
  CHROME_STEPS,
  ENTRY_RULE_LINES,
  MAX_ITEMS_PER_RUN,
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
    // was: "NEVER submit or publish" (old wording); approving is now named too
    expect(CHROME_STEPS[2]).toContain("NEVER submit, approve or publish");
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
    // was: "NEVER submit or publish" (old wording); approving is now named too
    expect(rules).toContain("NEVER submit, approve or publish");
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

describe("the vs agent prompt (guardrails after the 2026-12-05 incident)", () => {
  const prompt = chromePrompt("https://example.test/board");
  const rules = CHROME_RULES.join("\n");

  it("calls the agent the vs agent", () => {
    expect(AGENT_CALL_NAME).toBe("the vs agent");
    expect(prompt.split("\n")[0]).toContain("You are the vs agent.");
    expect(doc).toContain("You are the vs agent.");
  });

  it("saves as a draft and never submits, approves or publishes unless the owner says so in the same chat", () => {
    expect(CHROME_STEPS[2]).toContain(
      "NEVER submit, approve or publish it unless I say so in this same chat",
    );
    expect(rules).toContain("NEVER submit, approve or publish unless I say so in this same chat");
    expect(prompt).toContain("Save the value set in VSAC as a draft.");
  });

  it("does at most 10 items per run, then stops and reports", () => {
    expect(MAX_ITEMS_PER_RUN).toBe(10);
    expect(CHROME_STEPS[4]).toContain("up to 10 items in this run");
    expect(CHROME_STEPS[4]).toContain("stop and report");
    expect(rules).toContain("Do at most 10 items per run, then stop and report");
    // the old "until the list is empty" would run past the limit
    expect(prompt).not.toContain("until the list is empty");
  });

  it("types the value set name exactly as the item page shows it", () => {
    expect(CHROME_STEPS[1]).toContain("VALUE SET NAME exactly as the item page shows it");
    expect(CHROME_STEPS[1]).toContain("already safe for VSAC");
    expect(rules).toContain("Use the VALUE SET NAME exactly as the item page shows it");
  });

  it("authors only the larger of two items that are the same concept or nested, and tells the owner about the other", () => {
    const rule = CHROME_RULES.find((r) => r.includes("same concept"));
    expect(rule).toBeDefined();
    expect(rule).toContain("one contains the other");
    expect(rule).toContain("author the larger one only");
    expect(rule).toContain("tell me about the other instead of authoring it");
  });

  it("stops and reports, with VSAC's message verbatim, instead of guessing when VSAC rejects a field", () => {
    const rule = CHROME_RULES.find((r) => r.includes("rejects any field"));
    expect(rule).toBeDefined();
    expect(rule).toContain("stop and report instead of guessing");
    expect(rule).toContain("word for word");
  });

  it("every one of those lines is in the paste-ready prompt and in the docs file", () => {
    for (const line of [...CHROME_STEPS, ...CHROME_RULES]) {
      expect(prompt).toContain(line);
      expect(doc).toContain(line);
    }
  });

  it("still never tells the agent to verify or look anything up", () => {
    expect(prompt.toLowerCase()).not.toContain("verif");
  });
});
