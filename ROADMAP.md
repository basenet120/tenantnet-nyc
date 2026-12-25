# TENANTNET.NYC Roadmap

A living document of features under consideration. Items are grouped by theme,
not strict release order. Each entry captures the **what**, the **why**, and
the **open questions** — implementation specifics belong in design docs once
work is scoped.

---

## Theme: Adaptive Governance

The current platform assumes one structure: a tenant rep moderates, a
management rep observes, and tenants post. Real buildings are more varied.
Some have active tenant associations with officers and committees. Some are
co-ops or condos with formal boards and bylaws. The platform should let each
building **pick the governance model that matches reality** — without
forcing every building into the same shape.

### Tenant Association (TA) Mode

**Status:** Shipped in December 2026 (phase B8). A system admin turns it on for a building.
One vote for each registered unit; by default half of them are a quorum and a motion passes
with more than half of the votes cast, and whoever keeps the association can change both.
A vote is a roll call unless its motion is anonymous. For an election, the result is
recorded. The management rep is not told that a building has an association.

**What:** Optional governance layer for buildings with an organized TA.
Adds officer roles (President, Vice President, Secretary, Treasurer),
committee structures (Maintenance, Safety, Community Outreach, Legal),
and meeting tooling (agendas, minutes, motions, votes).

**Why:** Active TAs already do this work in messy email threads, group chats,
and shared docs. Centralizing it on the building's TENANTNET creates an
institutional memory that survives officer turnover and gives tenants a
clear way to participate.

**Open questions:**
- How do buildings opt in? System admin enables it, or tenant rep can?
- Voting: who's eligible (one per unit? one per registered tenant?
  weighted by lease holder?), what's the threshold for passing motions,
  how is a quorum defined?
- Anonymous votes vs roll-call votes — both have legitimate uses.
- Officer elections — handled in-platform, or just record the result?

### Co-op & Condo Board Mode

**Status:** Shipped in December 2026 (phase B9), on the meetings and motions of the tenant
association. The board types in what each unit's vote weighs (shares, or a percentage) and
the building's figures. Closed sessions are for board members only. Property management
reads open meetings and the results of motions voted at them, and writes nothing. Bylaws and
board packages go in the document vault, within its size limit. Not included: imports from an
offering plan or from accounting software, and bids from management.

**What:** Formal board governance for buildings with co-op shareholders or
condo unit owners. Adds: meeting scheduler with public agendas, motion
tracking with weighted votes (by shares for co-ops, by common interest for
condos), document storage for bylaws / house rules / meeting minutes,
financial dashboards (budget, reserves, special assessments), and integration
with property management companies as a recognized stakeholder role.

**Why:** Co-op and condo boards have **fiduciary duties** that differ from
TAs. They're legally distinct entities with formal voting requirements.
Currently they manage all of this through property management software
(BuildingLink, Cooperator) which is expensive, ugly, and doesn't include
the rank-and-file shareholders/owners as full participants.

**Open questions:**
- Do co-op and condo modes share infrastructure with TA mode, or are they
  separate variants?
- Document storage: where? Vercel Blob is fine for small files, but board
  packages can be 100MB+ PDFs.
- Voting weight: requires storing share counts (co-ops) or common-interest
  percentages (condos) per unit. Where does that data come from — manually
  entered by board, imported from offering plan?
- Property management integration: read-only stakeholder, or can they
  submit reports/bids back?
- Privacy: board executive sessions are confidential. How do we model
  closed-session minutes vs public minutes?

### Modular Role System

**Status:** Shipped in December 2026 (phase B7).

**What:** Refactor the current fixed role system (`tenant_rep`, `mgmt_rep`,
`system_admin`) into a permission grant model. Each role is a named bundle
of capabilities (post, comment, moderate, vote, sign documents, etc.).
Buildings choose which roles exist and assign them to admins/units.

**Why:** Hard-coded roles can't represent every governance model. A
permission-based approach lets a Brooklyn co-op board look very different
from a Bronx tenant association without forking the codebase.

**Open questions:**
- Migration path for existing buildings — auto-map current roles to default
  permission bundles.
- UI for building admins to compose their own roles, or only system admin
  can define new role types?
- Audit log requirements grow — who granted what permission to whom, when.

**As built:** A role is a name, a side of the building (the tenant side, or the management
side) and a set of permissions from a closed list (fourteen then), each for one thing an admin
may do: comment, post, read the posts for the tenant rep, moderate, see tenants' names, see
and rotate door codes, manage sections, handle reports, keep the vault, read every detail
of the admin log, keep the mutual-aid pages, give roles. The three roles there were are
built in, hold what they held, and cannot be changed or removed; every tenant rep,
management rep and system admin became one of them, with nothing changed in what it sees or
does. Only a system admin defines further roles (`/admin/system/roles`). In a building,
whoever holds the permission to give roles (a tenant rep does) gives an admin account one,
changes it or takes it away (`/admin/admins`): nobody gives more than they hold, nobody
changes their own role, and a building is never left with nobody who can give roles. A role
on the management side can be allowed to comment and nothing else, and a role never changes
sides: that is refused where roles are defined, where they are read, where they are asked,
and by the database. Defining, changing or removing a role, and giving one to an account,
changing it or taking it away, are each in the admin log, which names the role and never
the person. Roles are for admin accounts: a unit has none, and votes and signatures are not
permissions yet. `CLAUDE.md` ("Roles and permissions") has the list, the rules, and how a
later feature adds a permission.

---

## Theme: Documentation & Accountability

The platform's core value is creating a record that holds up. Right now we
record what tenants posted and when. Next we want to record what landlords
**received and saw**.

### Email Open & Read Tracking

**Status:** Shipped in December 2026 (phase B4).

**What:** When a report is sent to management or a city agency, embed an
invisible tracking pixel and link wrappers. Record every open event
(timestamp, IP region, user-agent class) and every link click. Display a
read-receipt timeline on the report record: "Opened 3 times — first
2026-04-15 09:12, last 2026-04-16 14:33."

**Why:** Landlords routinely claim they "didn't see the email" or "didn't
know about the issue." A documented open trail destroys that defense in
housing court. This is a small technical change that shifts the legal
balance significantly.

**Open questions:**
- Disclosure: NY law generally permits read receipts but tenants should
  know their report is being tracked. Add a clear notice on the send form.
- Image-blocking email clients (Apple Mail, Outlook with privacy settings)
  defeat pixel tracking. Use link-wrapping as a backup signal.
- Privacy boundary: track recipient opens (they consented by being a
  business contact), don't track CC'd tenants beyond what they expect.
- Storage: open events should live in a `EmailEvent` table tied to the
  outgoing report; design for high write volume from spam-and-pixel
  cycling.

**As built:** The recipient's copy of a report carries an invisible image and
has the links of the message wrapped. Each time the image is loaded or a link
is followed, the time, a coarse region (a country and a state) and the kind of
program are kept: never an IP address, and never the user-agent text. The
sender and the tenant rep get separate copies that are not tracked, and the
send form says that the report is tracked. A report's page shows the timeline
with a note on what an event does and does not show; a scanner's request is
shown and not counted as an open. `CLAUDE.md` ("Sent reports") has the rules.

### Report Lifecycle Tracking

**Status:** Shipped in December 2026 (phase B3).

**What:** Today, a sent report is fire-and-forget — we send it, then lose
sight of it. Add status tracking to outgoing reports: "Sent → Opened →
Replied → Resolved/Unresolved" with the tenant marking final outcome.
Create a unified inbox for the building showing all in-flight reports
across all tenants.

**Why:** Buildings need to see patterns. If 12 separate units each emailed
management about the same broken intercom and only 3 got a response, that's
visible at a glance — and actionable.

**Open questions:**
- How does "replied" get detected? Inbound email parsing via building's
  reply-to? Or manual mark by the tenant who got the reply?
- Cross-tenant visibility: who can see whose outgoing reports? Tenant rep
  always, original sender always — but other tenants?
- Aggregation across multiple reports about the same issue (a "thread"
  concept).

**As built:** Every sent report is kept as it was sent and cannot be edited or
deleted. Its status is sent, opened (set by the tracking), or replied, resolved
or unresolved, marked by hand by the sender or the tenant rep: nothing reads
incoming mail. A report is seen by the unit that sent it, the tenant rep and a
system admin inside the building; a management rep sees none. "The unit that
sent it" is the household that did: once a unit's door code is rotated, the
household that registers next does not see the reports of the one before it,
and the tenant rep still does. `/reports` is a unit's list of its own reports
and the tenant rep's inbox for the building, where reports about the same
issue are grouped into threads.

### Document Vault

**Status:** Shipped in December 2026 (phase B10). It stores nothing until the private
store exists: see `BLOCKERS.md`.

**What:** Per-building secure storage for important docs: leases, rent
history requests, DHCR responses, court filings, repair invoices, photos
of conditions over time. Tenant-owned documents are private to the unit;
building-owned documents (bylaws, board minutes, building-wide complaints)
are visible per role.

**Why:** Tenants lose paper records. Court cases require organized evidence.
A vault tied to the building's persistent forum keeps records in one
place, with the timestamps the platform already provides.

**As built:** A unit keeps its own documents at `/vault`: only that unit's account is
shown them, not the tenant rep, not a system admin, and rotating the unit's door code
deletes them. The tenant rep keeps the building's documents and chooses who each is for: the
tenant rep only, all tenants, or tenants and management. Files are in a private Vercel Blob
store, uploaded straight from the browser (50 MB a file; 500 MB a unit, 2 GB a building)
and read back only through the site, which checks who is asking first. No text is
extracted and nothing is searchable. A document cannot be shared into a post yet.
`CLAUDE.md` ("Document vault") has the rules.

---

## Theme: Privacy & Tenant Comfort

Tenants self-censor when they think their neighbors will see everything.
Some requests are embarrassing (mental health accommodations, hygiene
issues with neighbors, financial hardship). The platform needs gradient
privacy.

### Granular Post Visibility

**Status:** Shipped in December 2026 (phase B5).

**What:** Today posts are `public` (every unit and admin of the building)
or `private` (the poster and the tenant rep; a management rep never sees a
private post). Expand to: **unit-only** (only the poster's household),
**admin-only** (poster + tenant rep, hidden from other tenants), **named
recipients** (specific units the poster picks), and **private draft**
(saved but not yet sent).

**Why:** A leak from the bathroom upstairs is fine to post publicly. A
request for help with a tenant's hoarding situation, or a complaint about
a neighbor's domestic disturbance, needs more privacy. Forcing everything
into "public or fully private" makes the platform unusable for sensitive
issues.

**Open questions:**
- How do we present the privacy choice without making it overwhelming?
  Default to building-public, with a clear "make this private" affordance.
- Anonymous posting (visible to all but no unit attribution) is sometimes
  requested — but it undermines the platform's accountability model.
  Probably skip.
- Search: private posts shouldn't show up in other tenants' searches.

**As built:** A post has one of four levels, chosen when it is written: the whole building
(the default), the tenant rep only, the units its author chooses, or a draft that only its
author sees. The "unit-only" level above was dropped: posts are attributed to units, so it
was the same as a draft. There is no anonymous posting. Posts that were "private" became
"tenant rep only". No admin of any role opens a post to chosen units or a draft, so neither
can be moderated. A draft is changed, posted or deleted by the unit that wrote it; once
posted, a post's level and text are fixed. One rule, `postVisibilityWhere()`, decides every
page, count, email, digest and translation; there is no search yet. What a unit keeps below
the whole building belongs to the household that wrote it, not to the apartment: when the
unit's door code is rotated its drafts are deleted, and the household that registers next
is not shown its posts for the tenant rep, its posts to chosen units or the posts other
units shared with it. The tenant rep and the chosen units keep theirs. `CLAUDE.md` ("Roles,
and who may see what") has the table.

### Tenant-Only Spaces

**Status:** Shipped in December 2026 (phase B6).

**What:** Sections (forums-within-forums) that explicitly exclude
management and admin viewing. Tenant rep moderates but management rep
cannot see content. Useful for organizing collective action, discussing
landlord-tenant strategy, or sharing information that shouldn't reach the
landlord's eyes.

**Why:** The current "Management Rep" role reads every public post in the
building and may comment on them; it cannot post and never sees a private
post. This is the right default for transparency. But tenants
organizing a rent strike or preparing a class-action complaint need a
space where the landlord's representative literally cannot read what
they're planning.

**Open questions:**
- Section-level permissions vs post-level — pick one model, don't combine.
- Clearly mark tenant-only sections in the UI so people don't accidentally
  share the wrong post in the wrong section.
- What happens during legal discovery? The platform may have to produce
  these records anyway — be honest about that limit.

**As built:** A section can be marked tenant-only by the tenant rep. A management rep is
then shown neither the section nor anything in it, in any list, count, email or digest, and
is answered for it as for a section that does not exist. The choice is made per section,
not per post. The section is marked wherever tenants read or write in it, with a plain
statement that the platform stores these records and may have to hand them over if a court
orders it. Making a section tenant-only, and opening one again, are recorded in the audit
log; a section that holds posts written for the whole building cannot be opened to
management.

### Encrypted Direct Messaging

**Status:** Shipped in December 2026 (phase B14), as a web page and with the limits of one.

**What:** End-to-end encrypted DMs between any two tenants, or between a
tenant and the tenant rep. The platform server cannot read message
content. Useful for sensitive coordination, accommodation requests, and
rent strike logistics.

**Why:** Tenants currently do this on Signal or Telegram, fragmenting the
record and pulling people off-platform. Bringing it on-platform without
making the platform able to read content gets the best of both worlds.

**Open questions:**
- E2E key management is hard. Web platforms have weak primitives. Maybe
  defer until there's a mobile app and use Signal Protocol.
- Search and archival: by definition, the server can't index encrypted
  content. Users have to maintain their own DM history.
- Compliance: subpoenas can compel platforms to turn over data. E2E means
  we have nothing to turn over — this is a feature, but documenting it
  matters.

**As built:** `/messages`, for the units of a building and its tenant rep. A tenant turns
messages on with the account's password, in each browser they use, and can then write to
whoever else in the building did the same. The browser makes the key and keeps it. A message
is locked for each browser of the two sides, with a published standard (HPKE, RFC 9180) and
the browser's own cryptography. Two neighbors can compare a number to be sure that the site
gave them the right keys, and a browser says so, and stops, when the other side has a new one.
A household can block another, or the tenant rep. Management is not told that messages exist.

It is not as strong as an app made for it, and the page says so before the first message. The
program that opens the messages comes from the server, so whoever controls the site can change
it. There is no forward secrecy, and no way to get a lost key back: there is no backup, and a
message is deleted after 30 days. And there *is* something to turn over: who wrote to whom, on
which day and how often. There is no search, no photo and no translation.
`docs/messages-threat-model.md` has all of it; `CLAUDE.md` ("Messages") the rules for changing
it. Not done: a site of its own for messages, browsers that vouch for each other, a backup of
keys.

---

## Theme: Tenant Community & Mutual Aid

Beyond formal governance and complaints, buildings function as
neighborhoods. The platform can help neighbors actually act like
neighbors.

### Mutual Aid Board

**Status:** Shipped in December 2026 (phase B11).

**What:** Lightweight section for non-complaint posts: "I have an extra
A/C unit free to anyone who needs it," "Looking for a babysitter for
Thursday," "Anyone want to organize a hallway potluck?" Different visual
treatment from issue tracking — green/sage tones, no status workflow.

**Why:** Tenants form stronger associations when they know each other as
neighbors, not just complaint-filers. Building social fabric makes
collective action work better when it's needed.

### Skill Exchange / Local Resources

**Status:** Shipped in December 2026 (phase B11). The skills are a fixed list with a short
note, by unit and never by name; the list of resources is kept by the tenant rep and is for
businesses and services, not people.

**What:** Per-building directory of opt-in tenant skills (electrician,
nurse, lawyer, translator, plumber, contractor) so neighbors can ask each
other before paying for services. Includes a per-building list of trusted
local resources (laundromat with same-day service, the bodega that
delivers, the locksmith who takes Venmo).

**Why:** Knowledge transfer between long-time tenants and new tenants is
real value that gets lost when people move out. Capturing it is low-cost.

---

## Theme: Operational Excellence

Less glamorous but critical for the platform to scale.

### Multi-Building Tenant Reps

**Status:** Shipped in December 2026 (phase B7).

**What:** A tenant rep currently manages one building. Some experienced
organizers manage 3-5 buildings (tenant union staff, neighborhood TA
chairs). Allow a single admin account to manage multiple buildings with
clear scoping.

**As built:** An admin account has a role in each building it belongs to, and the roles can
differ: a tenant rep in one building can be on the management side of another. Giving a
role to an address that already has an admin account adds the building to that account,
which keeps its password; there is never a second account for one address. The account
works in one building at a time and goes from one to another with the building switcher in
the admin navigation. Nothing crosses: what it may see and do is the role it has in the
building it is in, read again on every request, and its email settings (forwarded posts,
the weekly digest) are kept for each building separately. Taking its role in a building
away signs it out of that building and leaves the others as they are.

### Audit Log

**Status:** Shipped in December 2026 (phase B1).

**What:** Immutable record of every administrative action: post deletion,
status change, role grant, settings change, QR code rotation. Critical for
trust — tenants need to verify that admins aren't censoring inconvenient
posts.

**As built:** An append-only table that the database itself refuses to
update or delete from. It records deleting a post or a comment, changing a
status, pinning, granting a role, rotating a door code, adding or changing
a section, a system admin entering or leaving a building, and the handling
of signup requests. Tenants and the tenant rep read their building's log at
`/audit-log`; a management rep does not. Each entry shows the admin's role,
never the account, and keeps no title or text of a post: what it says about
a post follows the same rule as the post itself. `CLAUDE.md` ("Audit log")
has the rules, and how a later feature records its own admin actions.

### Public Building Pages

**Status:** Shipped in December 2026 (phase B12), without figures from city agencies.

**What:** Each building gets an opt-in public page (no login required)
showing aggregate stats: "12 active issues, 3 resolved this month, last
HPD inspection 2026-02-14." No personal posts visible. Useful for
prospective tenants researching a building, journalists tracking landlord
patterns, and the building's own organizing efforts ("our building has 47
open complaints — sign the petition").

**As built:** Closed until the tenant rep opens it at `/admin/public-page`, which shows
beforehand exactly what will be public. The page has the building's name and address, how
many issues tenants have open and how many were marked fixed this month, and links to the
city's records. Only issues posted to the whole building are counted, a number below 5 is
not given, and nothing a tenant wrote, no unit and no name is on it. Opening and closing it
is in the admin log, and closing takes effect at once. The last inspection date and the
number of violations are not shown: that needs an importer for NYC Open Data, which is a
decision in `BLOCKERS.md`. Search engines are asked not to list the pages.

### Building Comparison & Pattern Detection

**Status:** Shipped in December 2026 (phase B12), as a list on the public page.

**What:** When the same landlord owns multiple buildings on the platform,
surface cross-building patterns: "This landlord's buildings average 15%
more open HPD violations than the borough median." Powerful for
journalists, regulators, and tenant organizers.

**As built:** A public page lists the other buildings recorded with the same management
company that have opened a page of their own, with the open issues of each and the number for
every 10 apartments. There is no average, because a number that is held back could be worked
out from one, and no comparison with a borough median.

---

## Theme: Internationalization & Accessibility

Already partially shipped (10 languages, RTL support). Continued work:

- **More languages**: French, Haitian Creole, Bengali and Korean.
  **Status:** Shipped in December 2026 (phase B13). A further language is one entry in
  `src/lib/languages.ts`.
- **Spoken-language audio recordings**: many older tenants prefer voice
  notes to typing. Allow voice-recorded post bodies that auto-transcribe
  to text.
  **Status:** Designed in December 2026 (phase B13), not built:
  [docs/voice-notes-design.md](docs/voice-notes-design.md). It waits for the
  choice of a transcription service.
- **WCAG 2.2 AA audit and remediation**: many tenants
  have visual or cognitive disabilities and the platform should be
  usable by everyone.
  **Status:** Audited against levels A and AA in December 2026 (phase B13),
  with an automated checker, by keyboard and by eye, and most of what was found
  is fixed. Still open: a test with a screen reader and with the people it is
  for, descriptions that authors can write for their photos, and a few forms
  that still disable their button or report an error in a passing message
  (sending a report, onboarding a building, the vault, the forms of meetings
  and motions).
- **Print-friendly views**: shipped in December 2026 (phase B2). Tenants
  take printed records to court. Every post and every sent report has a
  print view (`/post/[id]/print`, `/reports/[id]/print`) that the browser
  prints or saves as a PDF: the building, the author's unit, the times in
  New York time, the status and its recorded history, the photos and the
  comments. For the tenant side only: a management rep has none.
