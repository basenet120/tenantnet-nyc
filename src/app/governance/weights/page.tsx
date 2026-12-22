import { notFound } from "next/navigation";
import { WeightsForm } from "@/components/board-forms";
import { GovernanceFrame } from "@/components/governance-frame";
import { WeightTotals } from "@/components/weight-totals";
import { prisma } from "@/lib/db";
import { governanceOf, isBoard } from "@/lib/governance";
import { openGovernancePage } from "@/lib/governance-page";
import { can } from "@/lib/permissions";
import { listWeights, votersIn } from "@/lib/weights";
import { titled } from "@/lib/page-title";

export const generateMetadata = titled("gov_weights_title", async (session) => isBoard((await governanceOf(session))?.mode ?? "none") && can(session, "board"));

/** What each unit's vote weighs: shares in a co-op, percent of the common interest in a condo. For the board alone. */
export default async function WeightsPage() {
  const { session, governance, t, dir } = await openGovernancePage();
  const { mode, buildingId, buildingName } = governance;
  if (!isBoard(mode) || !can(session, "board")) notFound();
  const [units, totals] = await Promise.all([listWeights(prisma, session, mode), votersIn(prisma, buildingId, mode)]);

  return (
    <GovernanceFrame title={t(`gov_weights_title_${mode}`)} building={buildingName} back={{ href: "/governance", label: t("gov_back") }} dir={dir}>
      <p className="text-sm text-[var(--color-text-secondary)]">{t(`gov_weights_intro_${mode}`)}</p>
      <WeightTotals mode={mode} entered={totals.entered} voting={totals.voting} unweighed={totals.unweighed} t={t} />
      <WeightsForm mode={mode} units={units} />
    </GovernanceFrame>
  );
}
