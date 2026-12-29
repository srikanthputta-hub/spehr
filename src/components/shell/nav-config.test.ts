import { existsSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SYSTEM_ADMIN_TAB_IDS } from "@/lib/system-admin-search";
import {
  MODULES,
  OFFICE_MODULE,
  ROLES,
  activeModule,
  breadcrumbs,
  moduleById,
  railModules,
  roleForPath,
  roleHome,
  shellRoleFromStored,
} from "./nav-config";

const labels = (path: string, search = {}, name?: string) =>
  breadcrumbs(path, search, moduleById("lab")!, name).map((c) => c.label);

describe("rail role mapping", () => {
  it("starts each of the seven roles on the page the role gateway opens", () => {
    expect(ROLES.map((r) => [r.role, roleHome(r.role).to])).toEqual([
      ["Reception", "/admissions-board"],
      ["RN", "/nursing-board"],
      ["MD", "/physician-board"],
      ["Ancillary", "/ancillary-services"],
      ["Admin", "/admin-dashboard"],
      ["Finance", "/finance-board"],
      ["EHR", "/system-admin"],
    ]);
  });

  it("reaches every module from every role, once", () => {
    for (const { role } of ROLES) {
      const { own, other } = railModules(role);
      const ids = [...own, ...other].map((m) => m.id);
      expect(new Set(ids).size, role).toBe(ids.length);
      expect(ids.sort(), role).toEqual(MODULES.map((m) => m.id).sort());
    }
  });

  it("adds the open page to the role's list instead of hiding it with the others", () => {
    const { own, other } = railModules("RN", moduleById("finance"));
    expect(own.at(-1)?.id).toBe("finance");
    expect(other.map((m) => m.id)).not.toContain("finance");
    expect(railModules("RN", moduleById("worklists"))).toEqual(railModules("RN"));
  });

  it("finds the worklists by the name of the old task list", () => {
    expect(MODULES.some((m) => m.to === "/tasks")).toBe(false);
    expect(MODULES.filter((m) => m.keywords?.includes("task list")).map((m) => m.id)).toEqual([
      "worklists",
    ]);
  });

  it("covers every page route and names none that does not exist", () => {
    const pages = readdirSync("src/routes")
      .filter((f) => f.endsWith(".tsx") && !/^(__root|index|patient|print|tasks)/.test(f))
      .map((f) => `/${f.replace(".tsx", "")}`)
      .sort();
    const linked = [...new Set([...MODULES, OFFICE_MODULE].map((m) => m.to))].sort();
    expect(linked).toEqual(pages);
    expect(existsSync("src/routes/patient.$mrn.tsx")).toBe(true);
  });

  it("links every section of the command center", () => {
    const tabs = MODULES.filter((m) => m.to === "/system-admin").map(
      (m) => m.tab ?? "feature_controls",
    );
    expect(tabs.sort()).toEqual([...SYSTEM_ADMIN_TAB_IDS].sort());
  });

  it("understands the role codes already stored in browsers", () => {
    expect(shellRoleFromStored("PharmD")).toBe("Ancillary");
    expect(shellRoleFromStored("Lab")).toBe("Ancillary");
    expect(shellRoleFromStored("EHR")).toBe("EHR");
    expect(shellRoleFromStored("bogus")).toBeNull();
    expect(shellRoleFromStored(null)).toBeNull();
  });

  it("falls back to the role that uses the page", () => {
    expect(roleForPath("/finance-board/")).toBe("Finance");
    expect(roleForPath("/lab-board")).toBe("RN");
    expect(roleForPath("/patient/MRN-1")).toBe("RN");
  });
});

describe("where you are", () => {
  it("tells sections of one route apart", () => {
    expect(activeModule("/system-admin", { tab: "audit" })?.id).toBe("audit");
    expect(activeModule("/system-admin", { tab: "nope" })?.id).toBe("controls");
    expect(activeModule("/admissions-board/", {})?.id).toBe("admissions");
    expect(activeModule("/patient/MRN-1")).toBeNull();
  });

  it("gives a chart a trail back to the page it was opened from", () => {
    expect(labels("/patient/MRN-1", {}, "Ann Lee")).toEqual([
      "Ancillary services",
      "Laboratory",
      "Ann Lee · MRN-1",
    ]);
    expect(labels("/patient/MRN-1")).toEqual(["Ancillary services", "Laboratory", "MRN-1"]);
  });

  it("shows a trail on deep pages only, and does not link the page itself", () => {
    expect(labels("/nursing-board")).toEqual([]);
    expect(labels("/lab-board")).toEqual(["Ancillary services", "Laboratory"]);
    const deep = breadcrumbs(
      "/system-admin",
      { tab: "dictionary", subtab: "autoterm", packet: "acute-stroke" },
      moduleById("worklists")!,
    );
    expect(deep.map((c) => c.label)).toEqual([
      "Command center",
      "Medical dictionary",
      "Auto Terminologist",
      "acute-stroke",
    ]);
    expect(deep.map((c) => !!c.module)).toEqual([true, true, false, false]);
  });
});
