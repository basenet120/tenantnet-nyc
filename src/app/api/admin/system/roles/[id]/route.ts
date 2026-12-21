import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { changeRole, deleteRole } from "@/lib/role-definitions";

type Context = { params: Promise<{ id: string }> };

const NOT_FOUND = () => NextResponse.json({ error: "Role not found" }, { status: 404 });

/** Changes a defined role: `{ name?, permissions? }`. Its side never changes, and a built-in role is not found here. */
export async function PUT(request: Request, { params }: Context) {
  const session = await getSession();
  if (!session || session.type !== "admin" || !can(session, "define_roles")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const role = await changeRole(session, id, await request.json().catch(() => null));
  if (!role) return NOT_FOUND();
  if ("refusal" in role) return role.refusal;
  return NextResponse.json(role);
}

/** Removes a defined role that nobody holds. */
export async function DELETE(_request: Request, { params }: Context) {
  const session = await getSession();
  if (!session || session.type !== "admin" || !can(session, "define_roles")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const removed = await deleteRole(session, id);
  if (!removed) return NOT_FOUND();
  if ("refusal" in removed) return removed.refusal;
  return NextResponse.json(removed);
}
