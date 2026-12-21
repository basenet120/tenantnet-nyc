import Link from "next/link";
import styles from "./mutual-aid.module.css";

type Way = { href: string; title: string; description: string };

/**
 * The ways between the parts of mutual aid: the skills directory and the list of local
 * resources. Shown only where the viewer is already on the tenant side (a mutual-aid
 * section, the directory, the list), so a management rep is never offered them. The words
 * come from the app's strings, handed in by the page.
 */
export function MutualAidLinks({ label, ways, className = "" }: { label: string; ways: Way[]; className?: string }) {
  return (
    <nav aria-label={label} className={className}>
      <p className="section-label border-b-0 mb-2">{label}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {ways.map((way) => (
          <Link key={way.href} href={way.href} className={styles.way}>
            <span className="block font-display text-sm uppercase tracking-[0.06em]">{way.title}</span>
            <span className="block text-xs text-[var(--color-text-secondary)] mt-0.5">{way.description}</span>
          </Link>
        ))}
      </div>
    </nav>
  );
}

export const SKILLS_PATH = "/mutual-aid/skills";
export const RESOURCES_PATH = "/mutual-aid/resources";
