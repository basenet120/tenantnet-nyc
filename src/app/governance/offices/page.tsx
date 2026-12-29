import { notFound } from "next/navigation";
import { Folded, GovernanceFrame } from "@/components/governance-frame";
import { CommitteeForm, OfficeForm, VacateOffice } from "@/components/office-forms";
import { listCommittees, listOffices } from "@/lib/committees";
import { prisma } from "@/lib/db";
import { governanceOf, readsAsTenantSide } from "@/lib/governance";
import { OFFICES } from "@/lib/governance-limits";
import { openGovernancePage } from "@/lib/governance-page";
import { keepsMeetings } from "@/lib/meetings";
import { dayText } from "@/lib/new-york-time";
import { titled } from "@/lib/page-title";

export const generateMetadata = titled("gov_offices_title", (session) => readsAsTenantSide(session) && governanceOf(session));

/** Who holds each office and who sits on each committee, by unit. Neither grants anything, and the management side is shown neither. */
export default async function OfficesPage() {
  const { session, governance, t, lang, dir } = await openGovernancePage();
  if (!readsAsTenantSide(session)) notFound();
  const keeps = keepsMeetings(session);
  const [offices, committees, units] = await Promise.all([
    listOffices(session),
    listCommittees(session),
    // Every unit, whether or not it has registered: this page does not say which have.
    keeps ? prisma.unit.findMany({ where: { buildingId: governance.buildingId }, orderBy: [{ floor: "asc" }, { label: "asc" }], select: { id: true, label: true } }) : [],
  ]);

  return (
    <GovernanceFrame title={t("gov_offices_title")} building={governance.buildingName} back={{ href: "/governance", label: t("gov_back") }} dir={dir}>
      <p className="text-sm text-[var(--color-text-secondary)]">{t("gov_offices_intro")}</p>

      <section className="space-y-4">
        <h2 className="section-label">{t("gov_offices_heading")}</h2>
        <dl className="divide-y divide-[var(--color-border)] border-y border-[var(--color-border)]">
          {OFFICES.map((office) => {
            const held = offices.find((one) => one.office === office);
            return (
              <div key={office} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 text-sm">
                <dt className="text-[var(--color-text-secondary)]">{t(`audit_value_office_${office}`)}</dt>
                <dd className="flex flex-wrap items-center gap-3 text-offwhite">
                  {held ? (
                    <>
                      <span className="font-semibold">{held.unit}</span>
                      <span className="text-xs text-[var(--color-text-secondary)]">{t("gov_elected_on").replace("{date}", dayText(held.electedOn, lang))}</span>
                      {keeps && <VacateOffice office={office} />}
                    </>
                  ) : (
                    <span className="text-[var(--color-text-secondary)]">{t("gov_vacant")}</span>
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
        {keeps && (
          <Folded label={t("gov_office_new")}>
            <OfficeForm units={units} />
          </Folded>
        )}
      </section>

      <section className="space-y-4">
        <h2 className="section-label">{t("gov_committees_heading")}</h2>
        {committees.length === 0 && <p className="text-sm text-[var(--color-text-secondary)]">{t("gov_committees_empty")}</p>}
        <ul className="space-y-3">
          {committees.map((committee) => (
            <li key={committee.id} className="card-dark space-y-3">
              <p className="font-semibold text-offwhite break-words" dir="auto">
                {committee.name}
              </p>
              <p className="text-sm text-[var(--color-text-secondary)]">{committee.units.length > 0 ? committee.units.map((unit) => unit.label).join(", ") : t("gov_committee_nobody")}</p>
              {keeps && (
                <Folded label={t("gov_change")} about={committee.name}>
                  <CommitteeForm committee={{ id: committee.id, name: committee.name, unitIds: committee.units.map((unit) => unit.id) }} units={units} />
                </Folded>
              )}
            </li>
          ))}
        </ul>
        {keeps && (
          <Folded label={t("gov_committee_new")}>
            <CommitteeForm units={units} />
          </Folded>
        )}
      </section>
    </GovernanceFrame>
  );
}
