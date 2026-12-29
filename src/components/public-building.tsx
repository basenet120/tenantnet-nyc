import Link from "next/link";
import type { AppStrings } from "@/lib/get-app-strings";
import { MAX_COMPARED, MIN_SHOWN, type PublicCount, type PublicPage } from "@/lib/public-page";

/** A borough as a postal address has it: a proper name, the same in every language. */
const boroughName = (borough: string) => borough.replace(/(^|_)([a-z])/g, (_, gap: string, letter: string) => (gap && " ") + letter.toUpperCase());

/**
 * A building's public page: the page itself and, for whoever opens and closes it, the
 * preview of it, which is this same component. It draws `page` and knows nothing else.
 */
export function PublicBuilding({ page, t, lang, preview = false }: { page: PublicPage; t: (key: keyof AppStrings) => string; lang: string; preview?: boolean }) {
  const number = (value: number) => value.toLocaleString([lang, "en"]);
  const count = (value: PublicCount) => (value === null ? t("public_fewer").replace("{min}", number(MIN_SHOWN)) : number(value));
  const month = page.month.toLocaleDateString([lang, "en"], { timeZone: "America/New_York", month: "long", year: "numeric" });
  const Name = preview ? "h3" : "h1";
  const Heading = preview ? "h4" : "h2";

  return (
    <div className="space-y-10">
      <header>
        <Name className="text-3xl tracking-tight break-words">{page.name}</Name>
        <p className="mt-2 text-sm text-[var(--color-text-secondary)] break-words">
          {/* An address is written left to right in every language. */}
          <bdi dir="ltr">
            {page.name === page.address ? "" : `${page.address}, `}
            {boroughName(page.borough)}, NY {page.zip}
          </bdi>
          <span aria-hidden="true"> · </span>
          {t("public_units").replace("{count}", number(page.units))}
        </p>
      </header>

      <section>
        <Heading className="section-label">{t("public_numbers_heading")}</Heading>
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {[
            [t("public_open_label"), page.open] as const,
            [t("public_fixed_label").replace("{month}", month), page.fixedThisMonth] as const,
          ].map(([label, value]) => (
            <div key={label} className="card-dark flex flex-col-reverse justify-end gap-1">
              <dt className="text-sm text-[var(--color-text-secondary)]">{label}</dt>
              <dd className="font-display text-2xl text-offwhite">{count(value)}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-4 text-sm text-[var(--color-text-secondary)]">{t("public_numbers_note").replaceAll("{min}", number(MIN_SHOWN))}</p>
      </section>

      {page.records.length > 0 && (
        <section>
          <Heading className="section-label">{t("public_records_heading")}</Heading>
          <p className="mb-3 text-sm text-[var(--color-text-secondary)]">{t("public_records_note")}</p>
          <ul className="space-y-1">
            {page.records.map((record) => (
              <li key={record.type}>
                <a href={record.url} target="_blank" rel="noopener noreferrer" className="inline-block py-1.5 underline">
                  {t(`public_record_${record.type}`)}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      {page.compared.length > 0 && (
        <section>
          <Heading className="section-label">{t("public_compare_heading")}</Heading>
          <p className="mb-4 text-sm text-[var(--color-text-secondary)]">{t("public_compare_note").replace("{max}", number(MAX_COMPARED))}</p>
          <ul className="divide-y divide-[var(--color-border)] border-y border-[var(--color-border)]">
            {page.compared.map((building, index) => (
              <li key={building.slug ?? index} className="py-3">
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1 break-words">
                  {building.slug === null ? (
                    <>
                      <bdi className="text-offwhite">{building.name}</bdi>
                      <span className="badge badge-muted">{t("public_compare_this")}</span>
                    </>
                  ) : (
                    <Link href={`/building/${building.slug}`} prefetch={false} className="underline">
                      <bdi>{building.name}</bdi>
                    </Link>
                  )}
                </p>
                <p className="mt-1 flex flex-wrap gap-x-4 text-sm text-[var(--color-text-secondary)]">
                  <span>{t("public_units").replace("{count}", number(building.units))}</span>
                  <span>{t("public_compare_open").replace("{count}", count(building.open))}</span>
                  {building.openPerTen !== null && <span>{t("public_compare_rate").replace("{rate}", number(building.openPerTen))}</span>}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="text-sm text-[var(--color-text-secondary)]">{t("public_about")}</p>
    </div>
  );
}

/** Tells the tenants of a building whose public page is open that it is, with the way to it. */
export function PublicPageNotice({ slug, t }: { slug: string; t: (key: keyof AppStrings) => string }) {
  return (
    <p className="border-s-4 border-[var(--color-amber)] ps-4 text-sm text-[var(--color-text-secondary)]">
      {t("public_page_is_on")}{" "}
      <Link href={`/building/${slug}`} className="underline">
        {t("public_page_see")}
      </Link>
    </p>
  );
}
