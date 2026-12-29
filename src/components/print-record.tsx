import Link from "next/link";
import type { AppStrings } from "@/lib/get-app-strings";
import { PrintButton } from "./print-button";
import "./print-record.css";

type Translate = (key: keyof AppStrings) => string;

export type PrintedBuilding = { name: string; address: string; borough: string; zip: string };

/** A building's postal address on one line: "449 West 125th Street, Manhattan, NY 10027". */
export function buildingAddress(building: PrintedBuilding): string {
  const borough = building.borough.replace(/_/g, " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
  return `${building.address}, ${borough}, NY ${building.zip}`;
}

/**
 * The sheet a record is printed on: a light page on screen, and the only thing on paper.
 * Above it, on screen only, the way back and the print button. On it, the site and the
 * building at the top, and at the bottom where the record lives on the site, when it was
 * printed and by which kind of account. The record itself is `children`.
 *
 * Everything a reader must be able to check is passed in as text, so that the page that
 * builds a record decides every word of it.
 */
export function PrintRecord({
  t,
  dir,
  heading,
  about,
  building,
  back,
  address,
  printed,
  printedBy,
  screenNote,
  children,
}: {
  t: Translate;
  dir: string;
  heading: string;
  about: string;
  building: PrintedBuilding | null;
  back: { href: string; label: string };
  /** The record's own address on the site, printed in full: paper has no links. */
  address: { label: string; url: string };
  /** The time of printing, already in New York time with its zone. */
  printed: string;
  /** The kind of account that printed it: a role, or "a tenant account". Never a unit or a person. */
  printedBy: string;
  /** Something the person about to print is told, above the sheet. It is not printed. */
  screenNote?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="print-record-page" dir={dir}>
      <div className="print-record-toolbar">
        <Link href={back.href}>{back.label}</Link>
        <PrintButton />
        <p>{t("print_hint")}</p>
        {screenNote}
      </div>

      <article className="print-record">
        <header className="print-record-head">
          <p className="print-record-site">{t("tenantnet")}</p>
          <h1>{heading}</h1>
          {building && (
            <p className="print-record-building">
              {/* Many buildings are named by their street address: once is enough. */}
              {building.name !== building.address && (
                <>
                  <strong dir="auto">{building.name}</strong>
                  <br />
                </>
              )}
              {/* Its own direction: in a right-to-left page the house number would land at the end. */}
              <bdi>{buildingAddress(building)}</bdi>
            </p>
          )}
          <p className="print-record-note">{about}</p>
        </header>

        {children}

        <footer className="print-record-foot">
          <dl className="print-record-fields">
            <dt>{address.label}</dt>
            <dd>
              <span className="print-record-address" dir="ltr">
                {address.url}
              </span>
              <br />
              {t("print_address_note")}
            </dd>
            <dt>{t("print_printed")}</dt>
            <dd>{printed}</dd>
            <dt>{t("print_printed_by")}</dt>
            <dd>{printedBy}</dd>
          </dl>
          <p className="print-record-note">{t("audit_times")}</p>
        </footer>
      </article>
    </div>
  );
}
