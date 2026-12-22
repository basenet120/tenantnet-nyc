"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ACCOUNT_LIMITS } from "@/lib/account-input";
import type { BuiltInRole, Permission, RoleSide } from "@/lib/permissions";
import { useAdminI18n } from "./admin-i18n-provider";
import { useI18n } from "./i18n-provider";

/** A role as GET /api/admin/members names one: `ref` is what a request names it by. */
type ShownRole = { ref: string; key: BuiltInRole | null; name: string; side: RoleSide };
export type MemberItem = { id: string; email: string; name: string | null; role: ShownRole; you: boolean; mayChange: boolean };
export type OfferedRole = ShownRole & { permissions: Permission[] };

/**
 * The admin accounts of a building and the role each has there, for whoever gives roles.
 * It offers what the page was told the viewer may do; each request is decided again, and
 * recorded, by the route it calls.
 */
export function MembersManager({ members, roles }: { members: MemberItem[]; roles: OfferedRole[] }) {
  const { t } = useAdminI18n();
  const { t: tApp } = useI18n();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  // The role chosen for each account, before "Change role" is pressed.
  const [chosen, setChosen] = useState<Record<string, string>>({});

  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [newRole, setNewRole] = useState(roles.find((role) => role.side === "management")?.ref ?? roles[0]?.ref ?? "");

  // A built-in role by its string, a defined one by the name a system admin gave it.
  const roleName = (role: ShownRole) => (role.key ? tApp(`role_${role.key}`) : role.name);
  const sideName = (side: RoleSide) => (side === "tenant" ? t("admins_side_tenant") : t("admins_side_management"));
  const accountName = (member: MemberItem) => member.name || member.email;

  /** Sends one change, and reads the list again when it was made. What the route answered decides the message. */
  async function send(path: string, init: RequestInit, done: string, refusals: Record<number, string>): Promise<boolean> {
    setBusy(true);
    try {
      const response = await fetch(path, init);
      if (!response.ok) {
        toast.error(refusals[response.status] ?? t("admins_failed"));
        return false;
      }
      toast.success(done);
      router.refresh();
      return true;
    } catch {
      toast.error(t("admins_failed"));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const json = (method: string, body?: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

  function changeRole(member: MemberItem) {
    const role = chosen[member.id];
    if (!role || role === member.role.ref) return;
    return send(`/api/admin/members/${member.id}`, json("PATCH", { role }), t("admins_changed"), {});
  }

  function takeAway(member: MemberItem) {
    if (!window.confirm(t("admins_remove_confirm").replace("{account}", accountName(member)))) return;
    return send(`/api/admin/members/${member.id}`, json("DELETE"), t("admins_removed"), {});
  }

  async function give(event: FormEvent) {
    event.preventDefault();
    const given = await send("/api/admin/members", json("POST", { email: email.trim(), name: name.trim() || undefined, role: newRole }), t("admins_added"), {
      400: t("admins_add_invalid"),
      409: t("admins_add_refused"),
      429: t("admins_add_too_many"),
    });
    if (given) {
      setEmail("");
      setName("");
    }
  }

  const offered = roles.find((role) => role.ref === newRole);

  return (
    <>
      <div className="mt-8 card-dark border-l-[3px] border-l-sage">
        <p className="text-sm text-offwhite">{t("admins_intro")}</p>
        <p className="mt-3 text-xs text-[var(--color-text-secondary)]">{t("admins_management_note")}</p>
      </div>

      <div className="mt-8">
        {members.length === 0 ? (
          <p className="text-sm text-[var(--color-text-secondary)]">{t("admins_none")}</p>
        ) : (
          <ul className="divide-y divide-[var(--color-border)]">
            {members.map((member) => (
              <li key={member.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-offwhite break-words">
                    {accountName(member)}
                    {member.you && <span className="badge badge-muted ms-2">{t("admins_you")}</span>}
                  </p>
                  <p className="text-xs text-[var(--color-text-secondary)] break-all">{member.email}</p>
                  <p className="mt-1 text-xs">
                    <span className="text-terracotta-light">{roleName(member.role)}</span>
                    <span className={`badge ms-2 ${member.role.side === "tenant" ? "badge-sage" : "badge-amber"}`}>{sideName(member.role.side)}</span>
                  </p>
                </div>
                {member.mayChange ? (
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <select
                      aria-label={t("admins_role_label").replace("{account}", accountName(member))}
                      value={chosen[member.id] ?? member.role.ref}
                      onChange={(event) => setChosen({ ...chosen, [member.id]: event.target.value })}
                      disabled={busy}
                      className="max-w-[16rem]"
                    >
                      {roles.map((role) => (
                        <option key={role.ref} value={role.ref}>
                          {roleName(role)} ({sideName(role.side)})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => changeRole(member)}
                      aria-label={`${t("admins_change")}: ${accountName(member)}`}
                      disabled={busy || (chosen[member.id] ?? member.role.ref) === member.role.ref}
                      className="btn btn-outline btn-sm disabled:opacity-50"
                    >
                      {t("admins_change")}
                    </button>
                    <button type="button" onClick={() => takeAway(member)} disabled={busy} aria-label={`${t("admins_remove")}: ${accountName(member)}`} className="btn btn-danger btn-sm disabled:opacity-50">
                      {t("admins_remove")}
                    </button>
                  </div>
                ) : (
                  member.you && <p className="max-w-xs text-xs text-[var(--color-text-secondary)]">{t("admins_own")}</p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {roles.length > 0 && (
        <div className="mt-10">
          <h2 className="section-label">{t("admins_add_title")}</h2>
          <form onSubmit={give} className="card-dark">
            <p className="mb-4 text-sm text-[var(--color-text-secondary)]">{t("admins_add_desc")}</p>
            <div className="flex flex-wrap items-end gap-4">
              <div className="flex-1 min-w-[200px]">
                <label htmlFor="member-email">{t("admins_add_email")}</label>
                <input id="member-email" type="email" required maxLength={ACCOUNT_LIMITS.email} value={email} onChange={(event) => setEmail(event.target.value)} />
              </div>
              <div className="flex-1 min-w-[200px]">
                <label htmlFor="member-name">{t("admins_add_name")}</label>
                <input id="member-name" type="text" maxLength={ACCOUNT_LIMITS.name} value={name} onChange={(event) => setName(event.target.value)} />
              </div>
              <div className="flex-1 min-w-[200px]">
                <label htmlFor="member-role">{t("admins_add_role")}</label>
                <select id="member-role" value={newRole} onChange={(event) => setNewRole(event.target.value)}>
                  {roles.map((role) => (
                    <option key={role.ref} value={role.ref}>
                      {roleName(role)} ({sideName(role.side)})
                    </option>
                  ))}
                </select>
              </div>
              <button type="submit" disabled={busy} className="btn btn-primary disabled:opacity-50">
                {busy ? t("admins_add_sending") : t("admins_add_send")}
              </button>
            </div>
            {/* What the role that is about to be given may do, in the words the admin log uses. */}
            {offered && (
              <div className="mt-5 border-t border-[var(--color-border)] pt-4">
                <p className="uppercase-label text-[var(--color-text-secondary)]">
                  {t("admins_role_may")}: {roleName(offered)}
                </p>
                {offered.permissions.length === 0 ? (
                  <p className="mt-2 text-sm text-offwhite">{t("admins_role_reads_only")}</p>
                ) : (
                  <ul className="mt-2 list-disc ps-5 text-sm text-offwhite space-y-1">
                    {offered.permissions.map((permission) => (
                      <li key={permission} className="first-letter:uppercase">
                        {tApp(`audit_value_permission_${permission}`)}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </form>
        </div>
      )}
    </>
  );
}
