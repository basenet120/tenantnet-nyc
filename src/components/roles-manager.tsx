"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ROLE_NAME_MAX, type BuiltInRole, type Permission, type RoleSide } from "@/lib/permissions";
import { useAdminI18n } from "./admin-i18n-provider";
import { useI18n } from "./i18n-provider";

export type BuiltInItem = { key: BuiltInRole; side: RoleSide; permissions: Permission[] };
export type DefinedItem = { id: string; name: string; side: RoleSide; permissions: Permission[]; admins: number; buildings: number };
type MayHold = Record<RoleSide, Permission[]>;

const SIDES: RoleSide[] = ["tenant", "management"];

/**
 * The roles, for a system admin: the three that are built in, read-only, and the defined
 * ones with the forms that create, change and remove one. A form offers the permissions
 * the page was told a role on that side may hold; the route refuses anything else whatever
 * is sent to it.
 */
export function RolesManager({ builtIn, roles, mayHold }: { builtIn: BuiltInItem[]; roles: DefinedItem[]; mayHold: MayHold }) {
  const { t } = useAdminI18n();
  const { t: tApp } = useI18n();
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  // The role being defined.
  const [name, setName] = useState("");
  const [side, setSide] = useState<RoleSide>("tenant");
  const [held, setHeld] = useState<Permission[]>([]);
  // The role being changed: its id, and what the form holds of it.
  const [editing, setEditing] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editHeld, setEditHeld] = useState<Permission[]>([]);

  const sideName = (which: RoleSide) => (which === "tenant" ? t("roles_side_tenant") : t("roles_side_management"));
  const sideBadge = (which: RoleSide) => <span className={`badge ${which === "tenant" ? "badge-sage" : "badge-amber"}`}>{sideName(which)}</span>;

  /** Sends one change, and reads the roles again when it was made. A refusal is shown in the route's own words: they say which rule it was. */
  async function send(path: string, method: string, body: unknown, done: string): Promise<boolean> {
    setBusy(true);
    try {
      const response = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      if (!response.ok) {
        const answer: { error?: unknown } = await response.json().catch(() => ({}));
        toast.error(typeof answer.error === "string" ? answer.error : t("roles_failed"));
        return false;
      }
      toast.success(done);
      router.refresh();
      return true;
    } catch {
      toast.error(t("roles_failed"));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function define(event: FormEvent) {
    event.preventDefault();
    if (await send("/api/admin/system/roles", "POST", { name: name.trim(), side, permissions: held }, t("roles_created"))) {
      setName("");
      setHeld([]);
    }
  }

  async function save(event: FormEvent, role: DefinedItem) {
    event.preventDefault();
    if (await send(`/api/admin/system/roles/${role.id}`, "PUT", { name: editName.trim(), permissions: editHeld }, t("roles_saved"))) setEditing(null);
  }

  function remove(role: DefinedItem) {
    if (!window.confirm(t("roles_delete_confirm").replace("{role}", role.name))) return;
    return send(`/api/admin/system/roles/${role.id}`, "DELETE", undefined, t("roles_deleted"));
  }

  function edit(role: DefinedItem) {
    setEditing(role.id);
    setEditName(role.name);
    setEditHeld(role.permissions);
  }

  const toggled = (list: Permission[], permission: Permission, on: boolean) => (on ? [...list, permission] : list.filter((other) => other !== permission));

  /** What a role holds, in the words the admin log uses, or what it is left with when it holds nothing. */
  const holds = (permissions: Permission[], which: RoleSide) =>
    permissions.length === 0 ? (
      <p className="mt-2 text-xs text-[var(--color-text-secondary)]">{which === "tenant" ? t("roles_floor_tenant") : t("roles_floor_management")}</p>
    ) : (
      <ul className="mt-2 list-disc ps-5 text-sm text-offwhite space-y-1">
        {permissions.map((permission) => (
          <li key={permission} className="first-letter:uppercase">
            {tApp(`audit_value_permission_${permission}`)}
          </li>
        ))}
      </ul>
    );

  /** One tick box for each permission a role on `which` side may hold. */
  const choices = (which: RoleSide, list: Permission[], set: (next: Permission[]) => void, prefix: string) => (
    <fieldset className="mt-4">
      <legend className="uppercase-label text-[var(--color-text-secondary)]">{t("roles_permissions")}</legend>
      <div className="mt-2 space-y-2">
        {mayHold[which].map((permission) => (
          <label key={permission} htmlFor={`${prefix}-${permission}`} className="cursor-pointer">
            {/* The site's stylesheet lays every label out as a block, so the row is a span. */}
            <span className="flex items-start gap-3">
              <input
                id={`${prefix}-${permission}`}
                type="checkbox"
                checked={list.includes(permission)}
                onChange={(event) => set(toggled(list, permission, event.target.checked))}
                className="mt-1 shrink-0 accent-[var(--color-terracotta)]"
              />
              <span className="block text-sm text-offwhite first-letter:uppercase">{tApp(`audit_value_permission_${permission}`)}</span>
            </span>
          </label>
        ))}
      </div>
      <p className="mt-3 text-xs text-[var(--color-text-secondary)]">{which === "tenant" ? t("roles_floor_tenant") : t("roles_floor_management")}</p>
    </fieldset>
  );

  return (
    <>
      <div className="mt-8 card-dark border-l-[3px] border-l-sage">
        <p className="text-sm text-offwhite">{t("roles_intro")}</p>
      </div>
      <div className="mt-4 card-dark border-l-[3px] border-l-amber">
        <p className="uppercase-label text-[var(--color-text-secondary)]">{t("roles_wall_title")}</p>
        <p className="mt-2 text-sm text-offwhite">{t("roles_wall")}</p>
      </div>

      <div className="mt-10">
        <h2 className="section-label">{t("roles_built_in")}</h2>
        <p className="mb-4 text-xs text-[var(--color-text-secondary)]">{t("roles_built_in_note")}</p>
        <ul className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {builtIn.map((role) => (
            <li key={role.key} className="card-dark">
              <p className="text-sm font-semibold text-offwhite">
                {tApp(`role_${role.key}`)} <span className="ms-2">{sideBadge(role.side)}</span>
              </p>
              {holds(role.permissions, role.side)}
            </li>
          ))}
        </ul>
      </div>

      <div className="mt-10">
        <h2 className="section-label">{t("roles_defined")}</h2>
        {roles.length === 0 ? (
          <p className="text-sm text-[var(--color-text-secondary)]">{t("roles_none")}</p>
        ) : (
          <ul className="space-y-4">
            {roles.map((role) => (
              <li key={role.id} className="card-dark">
                {editing === role.id ? (
                  <form onSubmit={(event) => save(event, role)}>
                    <label htmlFor={`role-name-${role.id}`}>{t("roles_name")}</label>
                    <input id={`role-name-${role.id}`} type="text" required maxLength={ROLE_NAME_MAX} value={editName} onChange={(event) => setEditName(event.target.value)} />
                    <p className="mt-3 text-xs text-[var(--color-text-secondary)]">
                      {sideBadge(role.side)} <span className="ms-2">{t("roles_side_fixed")}</span>
                    </p>
                    {choices(role.side, editHeld, setEditHeld, `edit-${role.id}`)}
                    <div className="mt-4 flex flex-wrap gap-2">
                      <button type="submit" disabled={busy} className="btn btn-primary btn-sm disabled:opacity-50">
                        {t("roles_save")}
                      </button>
                      <button type="button" onClick={() => setEditing(null)} disabled={busy} className="btn btn-outline btn-sm">
                        {t("roles_cancel")}
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-offwhite break-words">
                        {role.name} <span className="ms-2">{sideBadge(role.side)}</span>
                      </p>
                      <p className="mt-1 text-xs text-[var(--color-text-secondary)]">
                        {role.admins === 0 ? t("roles_unused") : t("roles_held_by").replace("{admins}", String(role.admins)).replace("{buildings}", String(role.buildings))}
                      </p>
                      {holds(role.permissions, role.side)}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" onClick={() => edit(role)} disabled={busy} className="btn btn-outline btn-sm" aria-label={`${t("roles_edit")}: ${role.name}`}>
                        {t("roles_edit")}
                      </button>
                      <button
                        type="button"
                        onClick={() => remove(role)}
                        aria-label={`${t("roles_delete")}: ${role.name}`}
                        disabled={busy || role.admins > 0}
                        title={role.admins > 0 ? t("roles_in_use") : undefined}
                        className="btn btn-danger btn-sm disabled:opacity-50"
                      >
                        {t("roles_delete")}
                      </button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="mt-10">
        <h2 className="section-label">{t("roles_new")}</h2>
        <form onSubmit={define} className="card-dark">
          <label htmlFor="role-name">{t("roles_name")}</label>
          <input id="role-name" type="text" required maxLength={ROLE_NAME_MAX} value={name} onChange={(event) => setName(event.target.value)} />
          <p className="mt-1 text-xs text-[var(--color-text-secondary)]">{t("roles_name_hint")}</p>

          <fieldset className="mt-4">
            <legend className="uppercase-label text-[var(--color-text-secondary)]">{t("roles_side")}</legend>
            <div className="mt-2 flex flex-wrap gap-4">
              {SIDES.map((which) => (
                <label key={which} htmlFor={`role-side-${which}`} className="cursor-pointer">
                  <span className="flex items-center gap-2 text-sm text-offwhite">
                    <input
                      id={`role-side-${which}`}
                      type="radio"
                      name="role-side"
                      checked={side === which}
                      onChange={() => {
                        setSide(which);
                        // What the other side may not hold is dropped from the form with the side.
                        setHeld(held.filter((permission) => mayHold[which].includes(permission)));
                      }}
                      className="accent-[var(--color-terracotta)]"
                    />
                    {sideName(which)}
                  </span>
                </label>
              ))}
            </div>
            <p className="mt-2 text-xs text-[var(--color-text-secondary)]">{t("roles_side_fixed")}</p>
          </fieldset>

          {choices(side, held, setHeld, "new")}

          <button type="submit" disabled={busy} className="btn btn-primary mt-5 disabled:opacity-50">
            {busy ? t("roles_creating") : t("roles_create")}
          </button>
        </form>
      </div>
    </>
  );
}
