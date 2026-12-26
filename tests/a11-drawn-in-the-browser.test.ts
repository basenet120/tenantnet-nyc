import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import ModerationLayout from "@/app/admin/moderation/layout";
import OnboardLayout from "@/app/admin/onboard/layout";
import SectionsLayout from "@/app/admin/sections/layout";
import SignupsLayout from "@/app/admin/system/signups/layout";
import UnitsLayout from "@/app/admin/units/layout";
import SendReportLayout from "@/app/send-report/layout";
import { createAdmin, createBuilding, createUnit } from "./helpers/factories";
import { redirectTo } from "./helpers/page";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

// Six pages are drawn in the browser, which is sent them before the server knows who is
// looking. Each then asked a route for its rows, was refused, and drew the refusal: an error,
// or a form nobody could send. The layout beside each one now sends such a visitor on before
// anything is drawn, as the pages the server draws do for themselves.

type Layout = (props: { children: React.ReactNode }) => Promise<React.ReactNode>;
const PAGE = "the page";
const drawn = "drawn";
const LOGIN = "/admin/login";

const VISITORS = {
  nobody: async () => {},
  "a scanned door code, not registered yet": async (buildingId: string) => void (await signInAsUnit(await createUnit(buildingId, { isRegistered: false }))),
  "a unit": async (buildingId: string) => void (await signInAsUnit(await createUnit(buildingId))),
  "the tenant rep": async (buildingId: string) => void (await signInAsAdmin(await createAdmin("tenant_rep", buildingId))),
  "the management rep": async (buildingId: string) => void (await signInAsAdmin(await createAdmin("mgmt_rep", buildingId))),
  "a system admin who has entered the building": async (buildingId: string) => void (await signInAsAdmin(await createAdmin("system_admin", null), buildingId)),
  "a system admin who has entered no building": async () => void (await signInAsAdmin(await createAdmin("system_admin", null))),
};
type Visitor = keyof typeof VISITORS;

// Where each visitor is sent, or `drawn`. A page of a building is for the admins of one, as
// /admin is; a system page for a system admin, as /admin/system is; a report is sent by
// whoever is signed in, and the route says who may.
const IN_A_BUILDING: Record<Visitor, string> = {
  nobody: LOGIN,
  "a scanned door code, not registered yet": LOGIN,
  "a unit": LOGIN,
  "the tenant rep": drawn,
  "the management rep": drawn,
  "a system admin who has entered the building": drawn,
  "a system admin who has entered no building": "/admin/system",
};
const OF_THE_SYSTEM: Record<Visitor, string> = {
  nobody: LOGIN,
  "a scanned door code, not registered yet": LOGIN,
  "a unit": LOGIN,
  "the tenant rep": LOGIN,
  "the management rep": LOGIN,
  "a system admin who has entered the building": drawn,
  "a system admin who has entered no building": drawn,
};
const FOR_THE_SIGNED_IN: Record<Visitor, string> = {
  nobody: "/",
  "a scanned door code, not registered yet": "/register",
  "a unit": drawn,
  "the tenant rep": drawn,
  "the management rep": drawn,
  "a system admin who has entered the building": drawn,
  "a system admin who has entered no building": drawn,
};

const PAGES: [path: string, layout: Layout, answers: Record<Visitor, string>][] = [
  ["/send-report", SendReportLayout, FOR_THE_SIGNED_IN],
  ["/admin/units", UnitsLayout, IN_A_BUILDING],
  ["/admin/sections", SectionsLayout, IN_A_BUILDING],
  ["/admin/moderation", ModerationLayout, IN_A_BUILDING],
  ["/admin/system/signups", SignupsLayout, OF_THE_SYSTEM],
  ["/admin/onboard", OnboardLayout, OF_THE_SYSTEM],
];

describe.each(PAGES)("%s, which is drawn in the browser", (path, layout, answers) => {
  it.each(Object.keys(VISITORS) as Visitor[])("for %s", async (visitor) => {
    await VISITORS[visitor]((await createBuilding()).id);

    const answer = layout({ children: PAGE });

    if (answers[visitor] === drawn) expect(await answer).toBe(PAGE);
    else await expect(answer).rejects.toMatchObject(redirectTo(answers[visitor]));
  });

  it("is a page that asks nothing itself, so its layout has to", () => {
    expect(readFileSync(`src/app${path}/page.tsx`, "utf8")).toMatch(/^"use client";/);
  });
});
