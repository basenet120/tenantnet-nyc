"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { MUTUAL_AID_LIMITS } from "@/lib/mutual-aid-limits";
import { useI18n } from "./i18n-provider";
import styles from "./mutual-aid.module.css";

/** One entry of a building's list of local resources, as the page hands it over. */
export type LocalResourceItem = { id: string; name: string; description: string; phone: string | null; address: string | null; url: string | null };

type Fields = { name: string; description: string; phone: string; address: string; url: string };

const EMPTY: Fields = { name: "", description: "", phone: "", address: "", url: "" };

const fieldsOf = (resource: LocalResourceItem): Fields => ({
  name: resource.name,
  description: resource.description,
  phone: resource.phone ?? "",
  address: resource.address ?? "",
  url: resource.url ?? "",
});

/** The host of a stored web address, to show in place of the whole address. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * A building's list of local resources. With `manage`, the viewer keeps it: it may add an
 * entry, change one and remove one. Each of those is decided again, and recorded, by the
 * route it calls. Every field is shown as text; the only link out is a stored web address,
 * which the server accepted as http or https.
 */
export function LocalResources({ resources, manage }: { resources: LocalResourceItem[]; manage: boolean }) {
  const { t } = useI18n();
  const router = useRouter();
  // The id of the entry being changed, "new" while one is being added, or null.
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** Sends one change to the list, and reads the list again when it was made. */
  async function send(path: string, init: RequestInit, done: string): Promise<boolean> {
    setBusy(true);
    try {
      const response = await fetch(path, init);
      if (!response.ok) {
        const answer: { error?: unknown } = await response.json().catch(() => ({}));
        throw new Error(typeof answer.error === "string" ? answer.error : "");
      }
      toast.success(done);
      router.refresh();
      return true;
    } catch (error) {
      toast.error((error instanceof Error && error.message) || t("resources_error"));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function save(id: string | null, fields: Fields) {
    const init = { method: id ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(fields) };
    const saved = await send(id ? `/api/admin/resources/${id}` : "/api/admin/resources", init, id ? t("resources_saved") : t("resources_added"));
    if (saved) setEditing(null);
  }

  function remove(id: string) {
    if (!window.confirm(t("resources_remove_confirm"))) return;
    void send(`/api/admin/resources/${id}`, { method: "DELETE" }, t("resources_removed"));
  }

  return (
    <div className="space-y-6">
      {resources.length === 0 ? (
        <p className="text-sm text-[var(--color-text-secondary)] text-center py-12">{t("resources_empty")}</p>
      ) : (
        <ul className="space-y-3">
          {resources.map((resource) => (
            <li key={resource.id} className={`card-dark ${styles.entry}`}>
              {editing === resource.id ? (
                <ResourceForm
                  heading={t("resources_edit_heading")}
                  submit={t("resources_save")}
                  initial={fieldsOf(resource)}
                  busy={busy}
                  onSave={(fields) => save(resource.id, fields)}
                  onCancel={() => setEditing(null)}
                />
              ) : (
                <>
                  {/* On a phone the buttons go under the name. */}
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <h3 className="min-w-0 flex-1 basis-40 font-display text-base uppercase tracking-tight text-offwhite break-words">{resource.name}</h3>
                    {manage && (
                      <div className="flex shrink-0 gap-2">
                        <button type="button" disabled={busy} onClick={() => setEditing(resource.id)} className="btn btn-outline btn-sm" aria-label={`${t("resources_edit")}: ${resource.name}`}>
                          {t("resources_edit")}
                        </button>
                        <button type="button" disabled={busy} onClick={() => remove(resource.id)} className="btn btn-outline btn-sm" aria-label={`${t("resources_remove")}: ${resource.name}`}>
                          {t("resources_remove")}
                        </button>
                      </div>
                    )}
                  </div>
                  {resource.description && <p className="mt-2 text-sm text-offwhite whitespace-pre-wrap break-words">{resource.description}</p>}
                  <dl className="mt-3 space-y-1 text-sm">
                    {resource.phone && (
                      <div className="flex gap-2">
                        <dt className="text-[var(--color-text-secondary)]">{t("resources_phone_label")}</dt>
                        <dd>
                          {/* Only the digits of the number go into the link. */}
                          <a href={`tel:${resource.phone.replace(/[^0-9+]/g, "")}`} className={styles.link} dir="ltr">
                            {resource.phone}
                          </a>
                        </dd>
                      </div>
                    )}
                    {resource.address && (
                      <div className="flex gap-2">
                        <dt className="text-[var(--color-text-secondary)]">{t("resources_address_label")}</dt>
                        <dd className="text-offwhite break-words">{resource.address}</dd>
                      </div>
                    )}
                    {resource.url && (
                      <div className="flex gap-2">
                        <dt className="text-[var(--color-text-secondary)]">{t("resources_url_label")}</dt>
                        <dd className="break-all">
                          {/* Another site: opened without telling it where the visitor came from. */}
                          <a href={resource.url} target="_blank" rel="noopener noreferrer nofollow" className={styles.link} dir="ltr">
                            {hostOf(resource.url)}
                          </a>
                        </dd>
                      </div>
                    )}
                  </dl>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {manage &&
        (editing === "new" ? (
          <div className="card-dark">
            <ResourceForm
              heading={t("resources_add_heading")}
              submit={t("resources_add")}
              initial={EMPTY}
              busy={busy}
              onSave={(fields) => save(null, fields)}
              onCancel={() => setEditing(null)}
            />
          </div>
        ) : (
          <button type="button" disabled={busy || resources.length >= MUTUAL_AID_LIMITS.resourcesPerBuilding} onClick={() => setEditing("new")} className={`btn ${styles.button}`}>
            {t("resources_add_heading")}
          </button>
        ))}
    </div>
  );
}

/** The fields of one entry, for adding it or changing it. */
function ResourceForm({
  heading,
  submit,
  initial,
  busy,
  onSave,
  onCancel,
}: {
  heading: string;
  submit: string;
  initial: Fields;
  busy: boolean;
  onSave: (fields: Fields) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [fields, setFields] = useState(initial);
  const set = (field: keyof Fields) => (event: { target: { value: string } }) => setFields((now) => ({ ...now, [field]: event.target.value }));
  const optional = (label: string) => `${label} (${t("resources_optional")})`;

  function save(event: FormEvent) {
    event.preventDefault();
    onSave(fields);
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <p className="section-label">{heading}</p>
      {/* Businesses and services, not people: said where an entry is written. */}
      <p className="text-xs text-[var(--color-text-secondary)]">{t("resources_not_people")}</p>
      <div>
        <label htmlFor="resource-name">{t("resources_name_label")}</label>
        <input id="resource-name" type="text" value={fields.name} onChange={set("name")} placeholder={t("resources_name_placeholder")} maxLength={MUTUAL_AID_LIMITS.resourceName} required />
      </div>
      <div>
        <label htmlFor="resource-description">{optional(t("resources_description_label"))}</label>
        <textarea
          id="resource-description"
          value={fields.description}
          onChange={set("description")}
          placeholder={t("resources_description_placeholder")}
          maxLength={MUTUAL_AID_LIMITS.resourceDescription}
          rows={2}
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="resource-phone">{optional(t("resources_phone_label"))}</label>
          <input id="resource-phone" type="tel" value={fields.phone} onChange={set("phone")} maxLength={MUTUAL_AID_LIMITS.resourcePhone} dir="ltr" />
        </div>
        <div>
          <label htmlFor="resource-url">{optional(t("resources_url_label"))}</label>
          <input id="resource-url" type="url" value={fields.url} onChange={set("url")} placeholder="https://" maxLength={MUTUAL_AID_LIMITS.resourceUrl} dir="ltr" />
        </div>
      </div>
      <div>
        <label htmlFor="resource-address">{optional(t("resources_address_label"))}</label>
        <input id="resource-address" type="text" value={fields.address} onChange={set("address")} maxLength={MUTUAL_AID_LIMITS.resourceAddress} />
      </div>
      <p className="text-xs text-[var(--color-text-secondary)]">{t("resources_logged_note")}</p>
      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={busy} className={`btn ${styles.button}`}>
          {busy ? t("resources_saving") : submit}
        </button>
        <button type="button" disabled={busy} onClick={onCancel} className="btn btn-outline">
          {t("resources_cancel")}
        </button>
      </div>
    </form>
  );
}
