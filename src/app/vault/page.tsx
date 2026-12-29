import Link from "next/link";
import { redirect } from "next/navigation";
import { VaultDocuments, type VaultItem } from "@/components/vault-documents";
import { newYorkTime } from "@/lib/audit-log";
import { getSession, signedOutPath } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getAppStrings } from "@/lib/get-app-strings";
import { keptVaultWhere, vaultKeeper, vaultQuota, vaultToken, vaultUsage, vaultViewer, vaultWhere } from "@/lib/vault";
import { titled } from "@/lib/page-title";

export const generateMetadata = titled("vault_title");

/**
 * The document vault of the viewer's building: a unit's own documents, which only that
 * unit is shown, and the building's, each for the audience its uploader chose. Who is
 * shown what is decided in src/lib/vault.ts; this page only lists it.
 */
export default async function VaultPage() {
  const session = await getSession();
  if (!session) redirect(await signedOutPath());

  const viewer = await vaultViewer(session);
  // A system admin who has entered no building: there is no vault of every building.
  if (!viewer.buildingId) redirect("/admin/system");

  const { t, lang, dir } = await getAppStrings();
  const keeper = vaultKeeper(viewer);

  const [building, rows, used] = await Promise.all([
    prisma.building.findUnique({ where: { id: viewer.buildingId }, select: { name: true } }),
    prisma.vaultDocument.findMany({
      where: vaultWhere(viewer),
      orderBy: [{ storedAt: "desc" }, { id: "desc" }],
      // Not the file's address: that never leaves the server.
      select: { id: true, title: true, contentType: true, sizeBytes: true, storedAt: true, unitId: true, audience: true },
    }),
    // How much room is left is told to whoever keeps the documents, and to nobody else: a
    // total would count documents the others are not shown.
    keeper ? vaultUsage(keptVaultWhere(viewer)) : null,
  ]);

  const usage = used && { usedBytes: used.usedBytes, quotaBytes: vaultQuota(viewer).bytes };
  const items = (ofUnit: boolean): VaultItem[] =>
    rows
      .filter((row) => (row.unitId !== null) === ofUnit)
      .map((row) => ({
        id: row.id,
        title: row.title,
        contentType: row.contentType,
        sizeBytes: row.sizeBytes,
        added: row.storedAt ? newYorkTime(row.storedAt, lang) : "",
        audience: row.audience,
      }));
  const configured = vaultToken() !== null;

  return (
    <div className="min-h-dvh" dir={dir}>
      <header className="border-b-2 border-[var(--color-border)] px-5 sm:px-6 py-5">
        <div className="container-narrow flex items-center gap-4">
          <Link
            href="/dashboard"
            className="text-[var(--color-text-secondary)] hover:text-offwhite transition-colors"
            aria-label={t("nav_back_dashboard")}
          >
            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 rtl:-scale-x-100" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              <path
                fillRule="evenodd"
                d="M9.707 16.707a1 1 0 01-1.414 0l-6-6a1 1 0 010-1.414l6-6a1 1 0 011.414 1.414L5.414 9H17a1 1 0 110 2H5.414l4.293 4.293a1 1 0 010 1.414z"
                clipRule="evenodd"
              />
            </svg>
          </Link>
          <div className="flex-1">
            <h1 className="font-display text-2xl uppercase tracking-tight text-offwhite">{t("vault_title")}</h1>
            <p className="text-xs uppercase tracking-[0.15em] text-[var(--color-text-secondary)] mt-0.5"><bdi>{building?.name}</bdi></p>
          </div>
        </div>
      </header>

      <div className="container-narrow py-8 space-y-12">
        {!configured && (
          <p role="status" className="border-2 border-[var(--color-amber)] bg-[var(--color-amber)]/10 px-4 py-3 text-sm text-offwhite">
            {t("vault_not_set_up")}
          </p>
        )}

        {viewer.type === "unit" && (
          <section>
            <h2 className="section-label">{t("vault_unit_heading")}</h2>
            <p className="text-sm text-[var(--color-text-secondary)] mb-6">{t("vault_unit_intro")}</p>
            <VaultDocuments kind="unit" documents={items(true)} manage configured={configured} usage={usage} />
          </section>
        )}

        <section>
          <h2 className="section-label">{t("vault_building_heading")}</h2>
          <p className="text-sm text-[var(--color-text-secondary)] mb-6">
            {keeper === "building" ? t("vault_building_intro_manage") : t("vault_building_intro")}
          </p>
          <VaultDocuments
            kind="building"
            documents={items(false)}
            manage={keeper === "building"}
            configured={configured}
            usage={keeper === "building" ? usage : null}
          />
        </section>
      </div>
    </div>
  );
}
