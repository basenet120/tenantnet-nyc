"use client";

import { useState, type FormEvent } from "react";
import { GOVERNANCE_LIMITS, OFFICES, isOneOf, type OfficeCode } from "@/lib/governance-limits";
import { useI18n } from "./i18n-provider";
import { DATE_INPUT } from "./meeting-forms";
import { useSend } from "./use-send";

type UnitChoice = { id: string; label: string };

/** Records the result of an election: an office, the unit elected and the day. */
export function OfficeForm({ units }: { units: UnitChoice[] }) {
  const { t } = useI18n();
  const { busy, send } = useSend();
  const [office, setOffice] = useState<OfficeCode>(OFFICES[0]);
  const [unitId, setUnitId] = useState("");
  const [electedOn, setElectedOn] = useState("");

  function save(event: FormEvent) {
    event.preventDefault();
    void send(`/api/admin/governance/offices/${office}`, "PUT", { unitId, electedOn }, t("gov_saved"));
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <div>
        <label htmlFor="office">{t("gov_office_label")}</label>
        <select id="office" value={office} onChange={(event) => isOneOf(OFFICES, event.target.value) && setOffice(event.target.value)}>
          {OFFICES.map((one) => (
            <option key={one} value={one}>
              {t(`audit_value_office_${one}`)}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="office-unit">{t("gov_unit_label")}</label>
          <select id="office-unit" value={unitId} onChange={(event) => setUnitId(event.target.value)} required>
            <option value="">{t("gov_unit_choose")}</option>
            {units.map((unit) => (
              <option key={unit.id} value={unit.id}>
                {unit.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="office-elected">{t("gov_elected_label")}</label>
          <input id="office-elected" type="date" value={electedOn} onChange={(event) => setElectedOn(event.target.value)} required className={DATE_INPUT} />
        </div>
      </div>
      <p className="text-xs text-[var(--color-text-secondary)]">{t("gov_office_form_note")}</p>
      <button type="submit" disabled={busy} className="btn btn-primary">
        {t("gov_office_record")}
      </button>
    </form>
  );
}

/** Leaves an office vacant. */
export function VacateOffice({ office }: { office: OfficeCode }) {
  const { t } = useI18n();
  const { busy, send } = useSend();
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => window.confirm(t("gov_office_vacate_confirm")) && void send(`/api/admin/governance/offices/${office}`, "DELETE", undefined, t("gov_removed"))}
      aria-label={`${t("gov_office_vacate")}: ${t(`audit_value_office_${office}`)}`}
      className="btn btn-outline btn-sm"
    >
      {t("gov_office_vacate")}
    </button>
  );
}

/** Adds a committee or, with `committee`, changes or removes it. */
export function CommitteeForm({ committee, units }: { committee?: { id: string; name: string; unitIds: string[] }; units: UnitChoice[] }) {
  const { t } = useI18n();
  const { busy, send } = useSend();
  const [name, setName] = useState(committee?.name ?? "");
  const [seated, setSeated] = useState<string[]>(committee?.unitIds ?? []);
  const path = "/api/admin/governance/committees";
  const inputId = `committee-${committee?.id ?? "new"}`;

  async function save(event: FormEvent) {
    event.preventDefault();
    const saved = await send(committee ? `${path}/${committee.id}` : path, committee ? "PUT" : "POST", { name, unitIds: seated }, t("gov_saved"));
    if (saved && !committee) {
      setName("");
      setSeated([]);
    }
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <div>
        <label htmlFor={inputId}>{t("gov_committee_name_label")}</label>
        <input id={inputId} type="text" value={name} onChange={(event) => setName(event.target.value)} placeholder={t("gov_committee_name_placeholder")} maxLength={GOVERNANCE_LIMITS.committeeName} required dir="auto" />
      </div>
      <fieldset>
        <legend className="uppercase-label mb-2 text-[var(--color-text-secondary)]">{t("gov_committee_units_label")}</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-3">
          {units.map((unit) => (
            <label key={unit.id} className="cursor-pointer">
              {/* The site's stylesheet lays every label out as a block, so the row is a span. */}
              <span className="flex items-center gap-2 text-sm text-offwhite">
                <input
                  type="checkbox"
                  checked={seated.includes(unit.id)}
                  onChange={(event) => setSeated((now) => (event.target.checked ? [...now, unit.id] : now.filter((id) => id !== unit.id)))}
                  className="h-4 w-4 accent-[var(--color-terracotta)]"
                />
                {unit.label}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={busy} className="btn btn-primary btn-sm">
          {committee ? t("gov_save") : t("gov_committee_add")}
        </button>
        {committee && (
          <button
            type="button"
            disabled={busy}
            onClick={() => window.confirm(t("gov_committee_remove_confirm")) && void send(`${path}/${committee.id}`, "DELETE", undefined, t("gov_removed"))}
            aria-label={`${t("gov_committee_remove")}: ${committee.name}`}
            className="btn btn-outline btn-sm"
          >
            {t("gov_committee_remove")}
          </button>
        )}
      </div>
    </form>
  );
}
