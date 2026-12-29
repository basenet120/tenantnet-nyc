import "dotenv/config";
import { PrismaClient } from "../src/generated/prisma/client.js";
import { PrismaPg } from "@prisma/adapter-pg";
import { randomBytes } from "crypto";
import bcrypt from "bcryptjs";
import { generateBuildingRecordUrls } from "../src/lib/nyc-records.js";
import { generateBuildingEmail } from "../src/lib/building-email.js";
import { TENANT_REP } from "../src/lib/permissions.js";

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL! });
const prisma = new PrismaClient({ adapter });

async function main() {
  // Both admin accounts below get this password when they are first created. There is no
  // default: a default would be a password that anyone can read in this file.
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (!adminPassword) {
    throw new Error("ADMIN_PASSWORD is not set. Set it (and ADMIN_EMAIL) before seeding: the admin accounts are created with it.");
  }

  // 1. Create or find building for 449 West 125th Street
  const buildingData = {
    name: "449 West 125th Street",
    address: "449 West 125th Street",
    borough: "manhattan" as const,
    zip: "10027",
    block: "1964",
    lot: "55",
    bin: "1056573",
    floors: 5,
    totalUnits: 17,
    buildingType: "rent_stabilized" as const,
    amenities: [],
  };

  let building = await prisma.building.findFirst({
    where: { address: buildingData.address },
  });
  // False when the building was there before this run: it is then given nothing that its
  // tenant rep did not add.
  const isNewBuilding = !building;

  if (!building) {
    building = await prisma.building.create({
      data: {
        ...buildingData,
        replyEmail: generateBuildingEmail(buildingData.address, buildingData.zip),
      },
    });
  } else if (!building.replyEmail) {
    building = await prisma.building.update({
      where: { id: building.id },
      data: { replyEmail: generateBuildingEmail(building.address, building.zip) },
    });
  }

  // 2. Create system admin
  // Account emails are stored in lowercase (see src/lib/account-input.ts).
  const adminEmail = (process.env.ADMIN_EMAIL || "admin@tenantnet.nyc").trim().toLowerCase();
  const adminHash = await bcrypt.hash(adminPassword, 10);

  // A system admin holds the built-in role of that name (src/lib/permissions.ts), which is
  // in the code and not in a row: the account is marked, and belongs to no building.
  await prisma.admin.upsert({
    where: { email: adminEmail },
    update: { isSystemAdmin: true, memberships: { deleteMany: {} } },
    create: {
      email: adminEmail,
      passwordHash: adminHash,
      isSystemAdmin: true,
      name: "System Admin",
    },
  });

  // 3. Create tenant rep for the building
  const repEmail = "rep@tenantnet.nyc";
  const repHash = await bcrypt.hash(adminPassword, 10);

  // The tenant rep has the built-in role of that name in this building: a membership.
  const rep = await prisma.admin.upsert({
    where: { email: repEmail },
    update: { isSystemAdmin: false },
    create: {
      email: repEmail,
      passwordHash: repHash,
      name: "Tenant Rep",
    },
  });
  await prisma.adminMembership.upsert({
    where: { adminId_buildingId: { adminId: rep.id, buildingId: building.id } },
    update: { builtIn: TENANT_REP, roleId: null },
    create: { adminId: rep.id, buildingId: building.id, builtIn: TENANT_REP },
  });

  // 4. Seed 17 units: 1A on floor 1, then 2A-2D through 5A-5D
  const units: { floor: number; letter: string }[] = [{ floor: 1, letter: "A" }];
  for (let floor = 2; floor <= 5; floor++) {
    for (const letter of ["A", "B", "C", "D"]) {
      units.push({ floor, letter });
    }
  }

  for (const unit of units) {
    const label = `${unit.floor}${unit.letter}`;
    const existing = await prisma.unit.findFirst({
      where: { buildingId: building.id, label },
    });
    if (!existing) {
      await prisma.unit.create({
        data: {
          buildingId: building.id,
          floor: unit.floor,
          letter: unit.letter,
          label,
          qrToken: randomBytes(16).toString("hex"),
        },
      });
    }
  }

  // 5. Seed 5 default sections
  const sections = [
    { name: "Maintenance", slug: "maintenance", description: "Report and track maintenance issues", hasIssueTracking: true, sortOrder: 1 },
    { name: "Landlord Issues", slug: "landlord-issues", description: "Document landlord disputes and complaints", hasIssueTracking: true, sortOrder: 2 },
    { name: "Building Bulletins", slug: "bulletins", description: "Announcements, water shutoffs, events", hasIssueTracking: false, sortOrder: 3 },
    { name: "Community", slug: "community", description: "General discussion, selling, lending, recommendations", hasIssueTracking: false, sortOrder: 4 },
    { name: "Safety & Security", slug: "safety", description: "Door locks, suspicious activity, fire safety", hasIssueTracking: true, sortOrder: 5 },
  ];

  for (const section of sections) {
    const existing = await prisma.section.findFirst({
      where: { buildingId: building.id, slug: section.slug },
    });
    if (!existing) {
      await prisma.section.create({
        data: { ...section, buildingId: building.id },
      });
    }
  }

  // A building that starts here starts with a mutual-aid section, as one that a system
  // admin onboards does. A building that exists is left as it is: whether it has such a
  // section is its tenant rep's to decide, on /admin/sections.
  if (isNewBuilding) {
    await prisma.section.create({
      data: {
        name: "Mutual Aid",
        slug: "mutual-aid",
        description: "Offers, requests and invitations between neighbors",
        mutualAid: true,
        tenantOnly: true,
        sortOrder: 6,
        buildingId: building.id,
      },
    });
  }

  // 6. Generate NYC building records
  const existingRecords = await prisma.buildingRecord.count({
    where: { buildingId: building.id },
  });

  if (existingRecords === 0) {
    const recordUrls = generateBuildingRecordUrls({
      borough: building.borough,
      block: building.block,
      lot: building.lot,
      bin: building.bin,
      address: building.address,
    });

    for (const record of recordUrls) {
      await prisma.buildingRecord.create({
        data: {
          buildingId: building.id,
          recordType: record.recordType as never,
          url: record.url,
          label: record.label,
          description: record.description,
          autoGenerated: true,
        },
      });
    }

    console.log(`Generated ${recordUrls.length} NYC record links`);
  }

  console.log(`Seeded: 1 building, 2 admins (system + tenant rep), 17 units, 5 sections${isNewBuilding ? " and a mutual-aid section" : ""}`);
}

main()
  .then(() => prisma.$disconnect())
  .catch((e) => {
    console.error(e);
    prisma.$disconnect();
    process.exit(1);
  });
