"use client";

import { useState, type FormEvent } from "react";
import { FIGURE_KINDS, GOVERNANCE_LIMITS, isOneOf, type BoardMode, type Figure } from "@/lib/governance-limits";
import { useI18n } from "./i18n-provider";
import { useSend } from "./use-send";

/** What each unit's vote weighs, for whoever sits on the board. Sends the weights that were changed. */
export function WeightsForm({ mode, units }: { mode: BoardMode; units: { unitId: string; label: string; weight: string }[] }) {
  const { t } = useI18n();
  const { busy, send } = useSend();
  const [typed, setTyped] = useState<Record<string, string>>({});
  const changed = units.flatMap(({ unitId, weight }) => (typed[unitId] !== undefined && typed[unitId].trim() !== weight ? [{ unitId, weight: typed[unitId].trim() }] : []));

  async function save(event: FormEvent) {
    event.preventDefault();
    if (await send("/api/admin/governance/weights", "PUT", { weights: changed }, t("gov_saved"))) setTyped({});
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        {units.map(({ unitId, label, weight }) => (
          <div key={unitId}>
            <label htmlFor={`weight-${unitId}`}>{t("gov_weights_unit").replace("{unit}", label)}</label>
            <input
              id={`weight-${unitId}`}
              type="text"
              inputMode={mode === "coop" ? "numeric" : "decimal"}
              autoComplete="off"
              maxLength={8}
              value={typed[unitId] ?? weight}
              onChange={(event) => setTyped((now) => ({ ...now, [unitId]: event.target.value }))}
            />
          </div>
        ))}
      </div>
      <button type="submit" disabled={busy || changed.length === 0} className="btn btn-primary">
        {t("gov_save")}
      </button>
    </form>
  );
}

export type FigureFields = { kind: Figure; year: number; name: string; planned: string; actual: string };

/** Adds a line to the building's figures or, with `figure`, changes or removes one. */
export function FigureForm({ figure, year }: { figure?: { id: string } & FigureFields; year: number }) {
  const { t } = useI18n();
  const { busy, send } = useSend();
  const start = { kind: figure?.kind ?? FIGURE_KINDS[0], year: String(figure?.year ?? year), name: figure?.name ?? "", planned: figure?.planned ?? "", actual: figure?.actual ?? "" };
  const [fields, setFields] = useState(start);
  const set = (field: "year" | "name" | "planned" | "actual") => (event: { target: { value: string } }) => setFields((now) => ({ ...now, [field]: event.target.value }));
  const path = "/api/admin/governance/figures";
  const id = (field: string) => `figure-${figure?.id ?? "new"}-${field}`;

  async function save(event: FormEvent) {
    event.preventDefault();
    const body = { ...fields, year: Number(fields.year) };
    if (figure) await send(`${path}/${figure.id}`, "PUT", body, t("gov_saved"));
    else if (await send(path, "POST", body, t("gov_saved"))) setFields((now) => ({ ...now, name: "", planned: "", actual: "" }));
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor={id("kind")}>{t("gov_figure_kind_label")}</label>
          <select id={id("kind")} value={fields.kind} onChange={({ target: { value } }) => isOneOf(FIGURE_KINDS, value) && setFields((now) => ({ ...now, kind: value }))}>
            {FIGURE_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {t(`gov_figure_${kind}`)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={id("year")}>{t("gov_figure_year_label")}</label>
          <input id={id("year")} type="number" inputMode="numeric" min={GOVERNANCE_LIMITS.figureYears.min} max={GOVERNANCE_LIMITS.figureYears.max} step={1} value={fields.year} onChange={set("year")} required />
        </div>
      </div>
      <div>
        <label htmlFor={id("name")}>{t("gov_figure_name_label")}</label>
        <input id={id("name")} type="text" value={fields.name} onChange={set("name")} maxLength={GOVERNANCE_LIMITS.figureName} required dir="auto" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {(["planned", "actual"] as const).map((amount) => (
          <div key={amount}>
            <label htmlFor={id(amount)}>{t(`gov_figure_${amount}_label`)}</label>
            <input id={id(amount)} type="text" inputMode="decimal" autoComplete="off" maxLength={20} value={fields[amount]} onChange={set(amount)} dir="ltr" />
          </div>
        ))}
      </div>
      <p className="text-xs text-[var(--color-text-secondary)]">{t("gov_figure_form_note")}</p>
      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={busy} className="btn btn-primary">
          {figure ? t("gov_save") : t("gov_figure_add")}
        </button>
        {figure && (
          <button type="button" disabled={busy} onClick={() => window.confirm(t("gov_figure_remove_confirm")) && void send(`${path}/${figure.id}`, "DELETE", undefined, t("gov_removed"))} aria-label={`${t("gov_figure_remove")}: ${figure.name}`} className="btn btn-outline">
            {t("gov_figure_remove")}
          </button>
        )}
      </div>
    </form>
  );
}
