/**
 * What is said wherever someone reads or writes in a tenant-only section: that the
 * management rep cannot see it, and that this does not keep it from a court. The words come
 * from the app's strings (tenant_only_badge, tenant_only_notice, tenant_only_discovery),
 * handed in by the page so that server and client components can both show it.
 */
export function TenantOnlyNotice({ badge, notice, discovery, className = "" }: { badge: string; notice: string; discovery: string; className?: string }) {
  return (
    <div className={`border-2 border-sage bg-[var(--color-charcoal-light)] p-4 ${className}`}>
      <p className="text-sm text-offwhite">
        <span className="badge badge-sage me-2">{badge}</span>
        {notice}
      </p>
      <p className="mt-3 text-xs text-[var(--color-text-secondary)]">{discovery}</p>
    </div>
  );
}
