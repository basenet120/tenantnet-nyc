"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { put } from "@vercel/blob/client";
import { toast } from "sonner";
import { VAULT_AUDIENCES, VAULT_LIMITS, VAULT_TYPES, formatBytes } from "@/lib/vault-limits";
import { useI18n } from "./i18n-provider";

type Audience = (typeof VAULT_AUDIENCES)[number];

/** One document as the vault page lists it. Where its file is kept is not part of it. */
export type VaultItem = {
  id: string;
  title: string;
  contentType: string;
  sizeBytes: number;
  /** When it was stored, already worded for the reader. */
  added: string;
  /** Who a building's document is for. Null for a unit's own. */
  audience: Audience | null;
};

const AUDIENCE_LABEL = {
  reps: "vault_audience_reps",
  tenants: "vault_audience_tenants",
  everyone: "vault_audience_everyone",
} as const;

/** What a route answered when it refused, in its own words. */
class Refused extends Error {}

async function refusal(response: Response): Promise<Refused> {
  const answer: { error?: unknown } = await response.json().catch(() => ({}));
  return new Refused(typeof answer.error === "string" ? answer.error : "");
}

/**
 * A list of documents: a unit's own (`kind` "unit") or the building's. With `manage`, the
 * viewer keeps them: it may add one, delete one and, for the building's, choose who each
 * is for. Every one of these is decided again by the route it calls.
 */
export function VaultDocuments({
  kind,
  documents,
  manage,
  configured,
  usage,
}: {
  kind: "unit" | "building";
  documents: VaultItem[];
  manage: boolean;
  configured: boolean;
  usage: { usedBytes: number; quotaBytes: number } | null;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [audience, setAudience] = useState<Audience>(VAULT_AUDIENCES[0]);
  const [uploading, setUploading] = useState(false);
  // How far along the upload is, in percent. The store's client reports it, and may report
  // once more after the upload has ended: so this is a number to show, never the state.
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);

  function chooseFile(chosen: File | null) {
    setFile(chosen);
    // The file's own name, without its extension, unless a name was typed already.
    if (chosen && !name.trim()) setName(chosen.name.replace(/\.[^.]+$/, "").slice(0, VAULT_LIMITS.titleMax));
  }

  async function upload(event: FormEvent) {
    event.preventDefault();
    if (!file) return;
    // Checked again where the upload is authorized: these two only save a round trip.
    if (!Object.hasOwn(VAULT_TYPES, file.type)) return void toast.error(t("vault_wrong_type"));
    if (file.size > VAULT_LIMITS.maxFileBytes) return void toast.error(t("vault_too_large"));

    setProgress(0);
    setUploading(true);
    let id: string | null = null;
    try {
      const authorized = await fetch("/api/vault/uploads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: name.trim() || file.name,
          contentType: file.type,
          size: file.size,
          ...(kind === "building" && { audience }),
        }),
      });
      if (!authorized.ok) throw await refusal(authorized);
      const upload: { id: string; pathname: string; clientToken: string } = await authorized.json();
      id = upload.id;

      // Straight to the private store. The token is good for this one file and nothing else.
      await put(upload.pathname, file, {
        access: "private",
        token: upload.clientToken,
        contentType: file.type,
        onUploadProgress: ({ percentage }) => setProgress(Math.round(percentage)),
      });

      const confirmed = await fetch(`/api/vault/${id}/complete`, { method: "POST" });
      if (!confirmed.ok) throw await refusal(confirmed);

      toast.success(t("vault_uploaded"));
      setFile(null);
      setName("");
      if (fileInput.current) fileInput.current.value = "";
      router.refresh();
    } catch (error) {
      // Whatever got as far as the store is dropped, so it does not take up room.
      if (id) await fetch(`/api/vault/${id}`, { method: "DELETE" }).catch(() => null);
      toast.error((error instanceof Refused && error.message) || t("vault_upload_failed"));
    } finally {
      setUploading(false);
    }
  }

  /** Sends one change to a document's route, and reads the list again when it was made. */
  async function change(id: string, init: RequestInit, done: string) {
    setBusy(id);
    try {
      const response = await fetch(`/api/vault/${id}`, init);
      if (!response.ok) throw await refusal(response);
      toast.success(done);
      router.refresh();
    } catch (error) {
      toast.error((error instanceof Refused && error.message) || t("vault_error"));
    } finally {
      setBusy(null);
    }
  }

  function remove(id: string) {
    if (!window.confirm(t("vault_delete_confirm"))) return;
    void change(id, { method: "DELETE" }, t("vault_deleted"));
  }

  function shareWith(id: string, to: Audience) {
    const init = { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ audience: to }) };
    void change(id, init, t("vault_audience_saved"));
  }

  return (
    <div>
      {usage && (
        <p className="text-xs uppercase tracking-[0.15em] text-[var(--color-text-secondary)] mb-4">
          {t("vault_used_label")}: <span dir="ltr">{formatBytes(usage.usedBytes)} / {formatBytes(usage.quotaBytes)}</span>
        </p>
      )}

      {documents.length === 0 ? (
        <p className="text-sm text-[var(--color-text-secondary)] py-6">{t("vault_empty")}</p>
      ) : (
        <ul className="divide-y divide-[var(--color-border)] border-y border-[var(--color-border)]">
          {documents.map((document) => (
            <li key={document.id} className="py-4 flex flex-wrap items-center gap-x-4 gap-y-3">
              <div className="min-w-0 flex-1 basis-56">
                <p className="text-sm font-semibold text-offwhite break-words">{document.title}</p>
                <p className="mt-1 text-xs text-[var(--color-text-secondary)]">
                  <span dir="ltr" className="font-mono uppercase">{VAULT_TYPES[document.contentType] ?? ""} · {formatBytes(document.sizeBytes)}</span>
                  {" · "}
                  {t("vault_added_label")} {document.added}
                </p>
                {document.audience && !manage && (
                  <span className={`badge mt-2 ${document.audience === "everyone" ? "badge-amber" : "badge-muted"}`}>
                    {t(AUDIENCE_LABEL[document.audience])}
                  </span>
                )}
              </div>

              {document.audience && manage && (
                <select
                  aria-label={`${t("vault_audience_label")}: ${document.title}`}
                  // The site's own rule makes every select as wide as its row.
                  style={{ width: "auto", maxWidth: "100%" }}
                  value={document.audience}
                  disabled={busy === document.id}
                  onChange={(event) => shareWith(document.id, event.target.value as Audience)}
                >
                  {VAULT_AUDIENCES.map((option) => (
                    <option key={option} value={option}>
                      {t(AUDIENCE_LABEL[option])}
                    </option>
                  ))}
                </select>
              )}

              <div className="flex items-center gap-2">
                {/* Not a link to the file: a request to this site, which checks who is asking and
                    answers with a download. */}
                <a href={`/api/vault/${document.id}`} className="btn btn-outline btn-sm no-underline" aria-label={`${t("vault_download")}: ${document.title}`}>
                  {t("vault_download")}
                </a>
                {manage && (
                  <button type="button" className="btn btn-danger btn-sm" aria-label={`${t("vault_delete")}: ${document.title}`} disabled={busy === document.id} onClick={() => remove(document.id)}>
                    {t("vault_delete")}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {manage && configured && (
        <form onSubmit={upload} className="card-dark mt-8 space-y-5">
          <h3 className="font-display text-sm uppercase tracking-[0.08em] text-offwhite">{t("vault_upload_heading")}</h3>

          <div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="btn btn-outline btn-sm cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--color-terracotta)]">
                {t("vault_choose_file")}
                <input
                  ref={fileInput}
                  type="file"
                  accept={Object.keys(VAULT_TYPES).join(",")}
                  disabled={uploading}
                  onChange={(event) => chooseFile(event.target.files?.[0] ?? null)}
                  // Out of sight, not out of reach: the keyboard still gets to it.
                  className="sr-only"
                />
              </label>
              <span role="status" className="text-sm text-[var(--color-text-secondary)] break-all">{file ? file.name : t("vault_no_file")}</span>
            </div>
            <p className="mt-2 text-xs text-[var(--color-text-secondary)]">
              {t("vault_file_hint")} {t("vault_largest_label")}: <span dir="ltr">{formatBytes(VAULT_LIMITS.maxFileBytes)}</span>
            </p>
          </div>

          <div>
            <label htmlFor={`vault-name-${kind}`} className="section-label block">
              {t("vault_name_label")}
            </label>
            <input
              id={`vault-name-${kind}`}
              type="text"
              value={name}
              maxLength={VAULT_LIMITS.titleMax}
              onChange={(event) => setName(event.target.value)}
              placeholder={t("vault_name_placeholder")}
            />
          </div>

          {kind === "building" && (
            <div>
              <label htmlFor="vault-audience" className="section-label block">
                {t("vault_audience_label")}
              </label>
              <select id="vault-audience" value={audience} onChange={(event) => setAudience(event.target.value as Audience)}>
                {VAULT_AUDIENCES.map((option) => (
                  <option key={option} value={option}>
                    {t(AUDIENCE_LABEL[option])}
                  </option>
                ))}
              </select>
            </div>
          )}

          <button type="submit" disabled={!file || uploading} className="btn btn-primary w-full">
            {uploading ? `${t("vault_uploading")} ${progress}%` : t("vault_upload_button")}
          </button>
        </form>
      )}
    </div>
  );
}
