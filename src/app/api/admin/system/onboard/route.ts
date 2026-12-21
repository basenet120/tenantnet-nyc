import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { afterResponse } from "@/lib/after-response";
import { audited, roleValue } from "@/lib/audit-log";
import { randomBytes } from "crypto";
import { ACCOUNT_LIMITS, boundedText, normalizeEmail, passwordProblem } from "@/lib/account-input";
import { generateBuildingRecordUrls, lookupHpdBuildingId } from "@/lib/nyc-records";
import { generateBuildingEmail } from "@/lib/building-email";
import { sendRoleAddedEmail, sendTenantRepInvite } from "@/lib/email";
import { hashPassword } from "@/lib/passwords";
import { TENANT_REP, can } from "@/lib/permissions";
import { roleInEnglish } from "@/lib/role-wording";

export async function POST(request: Request) {
  const session = await getSession();
  if (!session || session.type !== "admin" || !can(session, "manage_buildings")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await request.json().catch(() => null)) ?? {};
  const {
    name, address, borough, zip, block, lot, bin,
    floors, totalUnits, yearBuilt, buildingType, amenities,
    managementCompany, managementPhone, managementEmail,
    tenantRepName, tenantRepEmail, tenantRepPassword,
    unitPattern,
  } = body;

  if (!address || !borough || !zip || !floors || !totalUnits) {
    return NextResponse.json({ error: "Missing required building fields" }, { status: 400 });
  }
  if (!tenantRepEmail || !tenantRepPassword) {
    return NextResponse.json({ error: "Tenant rep email and password are required" }, { status: 400 });
  }

  // The tenant rep's account is held to the same rules as every other account.
  const repEmail = normalizeEmail(tenantRepEmail);
  if (!repEmail) {
    return NextResponse.json({ error: "Tenant rep email is not a valid address" }, { status: 400 });
  }
  const repName = boundedText(tenantRepName, ACCOUNT_LIMITS.name);
  if (repName === null) {
    return NextResponse.json({ error: "Tenant rep name is too long" }, { status: 400 });
  }
  const problem = passwordProblem(tenantRepPassword);
  if (problem) {
    return NextResponse.json({ error: `Tenant rep ${problem.toLowerCase()}` }, { status: 400 });
  }
  // An address that has an admin account already is not given a second one: that account
  // becomes the new building's tenant rep as well, and keeps its own name and password.
  // A system admin's account belongs to no building, and is not made a rep of one.
  const existingAdmin = await prisma.admin.findUnique({ where: { email: repEmail }, select: { id: true, isSystemAdmin: true } });
  if (existingAdmin?.isSystemAdmin) {
    return NextResponse.json({ error: "A system admin's account cannot be a building's tenant rep" }, { status: 409 });
  }

  const passwordHash = await hashPassword(tenantRepPassword);

  // Single transaction
  const result = await audited(session, async (tx, record) => {
    // 1. Create building
    const building = await tx.building.create({
      data: {
        name: name || address,
        address,
        borough,
        zip,
        block: block || null,
        lot: lot || null,
        bin: bin || null,
        floors,
        totalUnits,
        yearBuilt: yearBuilt || null,
        buildingType: buildingType || "rent_stabilized",
        amenities: amenities || [],
        managementCompany: managementCompany || null,
        managementPhone: managementPhone || null,
        managementEmail: managementEmail || null,
        replyEmail: generateBuildingEmail(address, zip),
      },
    });

    // 2. Generate units
    const units: { floor: number; letter: string; label: string }[] = [];
    const pattern = unitPattern || "floor_letter"; // "floor_letter" or "sequential"

    if (pattern === "floor_letter") {
      const lettersPerFloor = Math.ceil(totalUnits / floors);
      const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".slice(0, lettersPerFloor);
      let count = 0;
      for (let floor = 1; floor <= floors && count < totalUnits; floor++) {
        for (const letter of letters) {
          if (count >= totalUnits) break;
          units.push({ floor, letter, label: `${floor}${letter}` });
          count++;
        }
      }
    } else {
      for (let i = 1; i <= totalUnits; i++) {
        const floor = Math.ceil(i / Math.ceil(totalUnits / floors));
        units.push({ floor, letter: String(i), label: String(i) });
      }
    }

    for (const unit of units) {
      await tx.unit.create({
        data: {
          buildingId: building.id,
          floor: unit.floor,
          letter: unit.letter,
          label: unit.label,
          qrToken: randomBytes(16).toString("hex"),
        },
      });
    }

    // 3. Create default sections
    const defaultSections = [
      { name: "Maintenance", slug: "maintenance", description: "Report and track maintenance issues", hasIssueTracking: true, sortOrder: 1 },
      { name: "Landlord Issues", slug: "landlord-issues", description: "Document landlord disputes and complaints", hasIssueTracking: true, sortOrder: 2 },
      { name: "Building Bulletins", slug: "bulletins", description: "Announcements, water shutoffs, events", hasIssueTracking: false, sortOrder: 3 },
      { name: "Community", slug: "community", description: "General discussion, selling, lending, recommendations", hasIssueTracking: false, sortOrder: 4 },
      { name: "Safety & Security", slug: "safety", description: "Door locks, suspicious activity, fire safety", hasIssueTracking: true, sortOrder: 5 },
      // Offers and requests between neighbours: no status, and never shown to management.
      { name: "Mutual Aid", slug: "mutual-aid", description: "Offers, requests and invitations between neighbors", hasIssueTracking: false, mutualAid: true, tenantOnly: true, sortOrder: 6 },
    ];

    for (const section of defaultSections) {
      await tx.section.create({
        data: { ...section, buildingId: building.id },
      });
    }

    // 4. The building's tenant rep: a new admin account, or one more building for the
    // account the address has. Either is the first entry of the new building's log.
    const held = { buildingId: building.id, builtIn: TENANT_REP };
    if (existingAdmin) {
      await tx.adminMembership.create({ data: { adminId: existingAdmin.id, ...held } });
      await record({ kind: "role_added", buildingId: building.id, subjectId: existingAdmin.id, details: { role: roleValue(TENANT_REP) } });
    } else {
      const admin = await tx.admin.create({
        data: {
          email: repEmail,
          passwordHash,
          name: repName || null,
          invitedBy: session.adminId,
          memberships: { create: held },
        },
      });
      await record({ kind: "role_granted", buildingId: building.id, subjectId: admin.id, details: { role: roleValue(TENANT_REP) } });
    }

    return { building, unitCount: units.length };
  });

  // 5. Generate building records from NYC identifiers (outside transaction — makes external API call)
  let recordCount = 0;
  try {
    const hpdBuildingId = (block && lot) ? await lookupHpdBuildingId(borough, block, lot) : null;
    const recordUrls = generateBuildingRecordUrls({
      borough,
      block,
      lot,
      bin,
      address,
      hpdBuildingId: hpdBuildingId,
    });

    for (const record of recordUrls) {
      await prisma.buildingRecord.create({
        data: {
          buildingId: result.building.id,
          recordType: record.recordType as never,
          url: record.url,
          label: record.label,
          description: record.description,
          autoGenerated: true,
        },
      });
    }
    recordCount = recordUrls.length;
  } catch {
    // Record generation is best-effort — building is already created
  }

  // The email goes once the response has gone out. A new account is sent the password that
  // was typed for it. An account that existed has its own, and is told of the building only.
  await afterResponse(() =>
    existingAdmin
      ? sendRoleAddedEmail(repEmail, result.building.name, roleInEnglish(TENANT_REP))
      : sendTenantRepInvite(repEmail, result.building.name, tenantRepPassword),
  );

  return NextResponse.json({
    buildingId: result.building.id,
    buildingName: result.building.name,
    unitCount: result.unitCount,
    recordCount,
    // Said only when it is so: the password typed here was not used.
    ...(existingAdmin && { existingAccount: true }),
  });
}
