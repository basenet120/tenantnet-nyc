import { notFound } from "next/navigation";
import { FigureForm } from "@/components/board-forms";
import { Folded, GovernanceFrame } from "@/components/governance-frame";
import { newYorkTime } from "@/lib/audit-log";
import { centsAsTyped, dollars, listFigures, totalOf, type FigureLine } from "@/lib/figures";
import { governanceOf, isBoard, readsAsTenantSide } from "@/lib/governance";
import { FIGURE_KINDS } from "@/lib/governance-limits";
import { openGovernancePage } from "@/lib/governance-page";
import { newYorkLocal } from "@/lib/new-york-time";
import { can } from "@/lib/permissions";
import { roleText } from "@/lib/role-wording";
import { titled } from "@/lib/page-title";

export const generateMetadata = titled("gov_finances_title", async (session) => isBoard((await governanceOf(session))?.mode ?? "none") && readsAsTenantSide(session));

/** The figures a board has typed in, by year. For the tenant side of a co-op or a condo. */
export default async function FinancesPage() {
  const { session, governance, t, lang, dir } = await openGovernancePage();
  if (!isBoard(governance.mode) || !readsAsTenantSide(session)) notFound();
  const lines = await listFigures(session);
  const keeps = can(session, "board");
  const thisYear = Number(newYorkLocal(new Date()).slice(0, 4));
  const years = [...new Set(lines.map((line) => line.year))];

  const amounts = (of: Pick<FigureLine, "plannedCents" | "actualCents">) => (
    <dl className="grid grid-cols-2 gap-3 text-sm">
      {(["planned", "actual"] as const).map((which) => {
        const cents = of[`${which}Cents`];
        return (
          <div key={which} className="min-w-0">
            <dt className="text-xs text-[var(--color-text-secondary)]">{t(`gov_figure_${which}`)}</dt>
            <dd className="break-words text-offwhite">{cents === null ? "–" : dollars(cents, lang)}</dd>
          </div>
        );
      })}
    </dl>
  );

  return (
    <GovernanceFrame title={t("gov_finances_title")} building={governance.buildingName} back={{ href: "/governance", label: t("gov_back") }} dir={dir}>
      <p className="text-sm text-[var(--color-text-secondary)]">{t("gov_finances_by_hand")}</p>
      {years.length === 0 && <p className="text-sm text-[var(--color-text-secondary)]">{t("gov_finances_empty")}</p>}

      {years.map((year, index) => (
        <details key={year} open={index === 0}>
          <summary className="cursor-pointer font-display text-2xl text-offwhite">{year}</summary>
          <div className="mt-4 space-y-8">
            {FIGURE_KINDS.map((kind) => {
              const group = lines.filter((line) => line.year === year && line.kind === kind);
              if (group.length === 0) return null;
              return (
                <section key={kind} className="space-y-3">
                  <h2 className="section-label">{t(`gov_figure_${kind}`)}</h2>
                  <ul className="divide-y divide-[var(--color-border)] border-y border-[var(--color-border)]">
                    {group.map((line) => (
                      <li key={line.id} className="space-y-2 py-4">
                        <p className="font-semibold text-offwhite break-words" dir="auto">
                          {line.name}
                        </p>
                        {amounts(line)}
                        <p className="text-xs text-[var(--color-text-secondary)]">
                          {t("gov_figure_changed").replace("{when}", newYorkTime(line.updatedAt, lang)).replace("{role}", () => roleText(line.updatedByRole, t))}
                        </p>
                        {keeps && (
                          <Folded label={t("gov_change")} about={line.name}>
                            <FigureForm
                              key={line.updatedAt.getTime()}
                              year={year}
                              figure={{ id: line.id, kind, year, name: line.name, planned: centsAsTyped(line.plannedCents), actual: centsAsTyped(line.actualCents) }}
                            />
                          </Folded>
                        )}
                      </li>
                    ))}
                  </ul>
                  <p className="text-xs uppercase tracking-[0.15em] text-[var(--color-text-secondary)]">{t("gov_figure_total")}</p>
                  {amounts(totalOf(group))}
                </section>
              );
            })}
          </div>
        </details>
      ))}

      {keeps && (
        <Folded label={t("gov_figure_new")}>
          <FigureForm year={thisYear} />
        </Folded>
      )}
    </GovernanceFrame>
  );
}
