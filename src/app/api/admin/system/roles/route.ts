import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { defineRole, listRoles } from "@/lib/role-definitions";

// The roles a system admin defines. Everyone else is answered as on the other system
// routes: 401, whoever they are.

/** The built-in roles, the defined ones and what each side may hold. */
export async function GET() {
  const session = await getSession();
  if (!session || session.type !== "admin" || !can(session, "define_roles")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return NextResponse.json(await listRoles());
}

/** Defines a role: `{ name, side, permissions }`. */
export async function POST(request: Request) {
  const session = await getSession();
  if (!session || session.type !== "admin" || !can(session, "define_roles")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const role = await defineRole(session, await request.json().catch(() => null));
  if ("refusal" in role) return role.refusal;
  return NextResponse.json(role, { status: 201 });
}
