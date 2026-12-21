# CLAUDE.md

Guidance for coding sessions working in this repository. It holds what cannot be learned
from a glance at a file. Setup and deployment are in [README.md](README.md), the test
harness in [tests/README.md](tests/README.md), what waits on the maintainer in
[BLOCKERS.md](BLOCKERS.md).

## Project

TENANTNET.NYC: a private forum and issue tracker for the tenants of an apartment building.
Built for 449 West 125th Street, a 17-unit rent-stabilized building in Harlem; the data
model holds any number of buildings. The management rep represents the landlord, the party
tenants organize against. Much of the code exists to keep tenants' private posts, names and
contact details away from that role and from other buildings.

## Stack

Versions are the ones in `package.json`.

- **Next.js 16.4.5** (App Router, Turbopack), **React 19.2.4**, **TypeScript 5**.
  This Next.js has breaking changes against older versions: read the guide in
  `node_modules/next/dist/docs/` before writing Next.js code (`AGENTS.md` says the same).
- **Prisma 7.10.1** with `@prisma/adapter-pg`, on **PostgreSQL 17**.
- **Tailwind CSS 4**, configured in CSS (`src/app/globals.css`); there is no
  `tailwind.config.ts`. shadcn components are in `src/components/ui/`.
- **Vitest 5.1.2** against a real local Postgres database.
- `@vercel/blob` 2 for photos and the document vault, `sharp` 0.35.5 for photos, `resend`
  6.12.3 for email, `@anthropic-ai/sdk` 0.91.1 for translation, `bcryptjs` for passwords,
  `qrcode` for door codes.
- **Node.js 26** in CI. Deployed on Vercel.

## Commands

```bash
npm ci                       # install; also generates the Prisma client
npm run dev                  # dev server, port 3000 (-- --port <n> for another)
npm run lint                 # eslint --max-warnings 0: a warning fails it too
npm run typecheck            # tsc --noEmit
npm test                     # vitest run; needs local Postgres
npx vitest run tests/<file>  # one test file
npm run build                # prisma generate && next build
npm start                    # serve the build

npx prisma migrate deploy    # apply the migrations to the database in .env
npx prisma migrate status    # names that database; says what is not applied
npx prisma migrate dev --name <name>   # write and apply a migration after a schema change
npx prisma generate          # regenerate the client; migrate dev does not do it
npx prisma db seed           # 1 building, 17 units, 6 sections, 2 admins; needs ADMIN_PASSWORD
npx prisma studio            # browse the data
npx tsx scripts/prewarm-translations.ts   # translate everything ahead of time; needs ANTHROPIC_API_KEY
```

Before a pull request: lint, typecheck, test and build must pass. CI
(`.github/workflows/ci.yml`) runs exactly these four on every pull request and on pushes to
`main` and `integration`, on Node 26 with a Postgres 17 service and no secrets.

## Environment

`.env.example` lists every variable with a comment; README.md has the table. Points that
bite:

- **Use one file, `.env`.** Next.js reads `.env.local` too and lets it win. The Prisma CLI
  (`prisma.config.ts`), the seed and the tests read `.env` only. With both files the app
  and the migrations can be on different databases.
- Run `npx prisma migrate status` and read the database it names before running anything
  against a database.
- `RESEND_API_KEY`, `ANTHROPIC_API_KEY`, `BLOB_READ_WRITE_TOKEN` and
  `VAULT_READ_WRITE_TOKEN` are optional. Without one, the code skips that feature and says
  so, in the log or, for the vault, on its page and with a 503 from its routes; it never
  throws. Keep it that way: CI and every local setup run without them.
- `VAULT_READ_WRITE_TOKEN` is the token of a second Blob store, a private one. Given no
  token, the Blob client falls back to `BLOB_READ_WRITE_TOKEN`, the public photo store:
  see "Document vault".
- `NEXT_PUBLIC_SITE_URL` is inlined when the app is built. Build absolute links with
  `getSiteUrl()` (`src/lib/site-url.ts`), never with a hard-coded origin.

## Where things are

```
prisma/schema.prisma      the models; prisma/migrations/ is what builds a database
prisma/seed.ts            first building and admins
src/app/                  pages and route handlers (API under src/app/api/)
src/app/r/                the two public tracking addresses of a sent report
src/components/           client and server components; ui/ is shadcn
src/lib/                  everything shared: see below
src/i18n/                 interface strings, English only; strings.ts puts the files together
src/generated/prisma/     generated client, gitignored
scripts/                  prewarm-translations.ts
tests/                    *.test.ts, helpers/, setup/
```

`UI_OVERHAUL.md` and `docs/superpowers/` are the design notes and plan the project started
from in April 2026. Nobody keeps them current: do not read them as a description of the
code.

`src/lib/`:

| File | What it owns |
| --- | --- |
| `auth.ts` | `getSession()`, `getRegisteringUnit()`, `signedOutPath()`, `sessionBuildingId()`, `createUnitSession()`, `createAdminSession()`, `setSessionCookie()`, `deleteExpiredSessions()`; `nextAccountStart()`: when the account begins that a rotated door code starts |
| `post-filters.ts` | `postVisibilityWhere()`, `canViewPost()`, `sectionVisibilityWhere()`, `canSeeTenantNames()`: who sees which post and which section; `accountStart()`: a unit viewer's `since` |
| `post-input.ts` | `readPostInput()`, `postColumns()`, `postLevelsFor()`: what a request that writes a post may hold, checked once for `POST /api/posts` and `PUT /api/posts/[id]` |
| `reports.ts` | `reportVisibilityWhere()`, `canSeeReports()`, `readReport()`, `listReports()`, `listReportThreads()`, `markReport()`, `threadReport()`: who sees which sent report, and what may be done to one |
| `report-tracking.ts` | `newTrackingToken()`, `trackingTokenHash()`, `wrapLinks()`, `agentClass()`, `coarseRegion()`, `recordOpen()`, `recordClick()`: tracking of the recipient's copy of a report |
| `report-email.ts`, `report-wording.ts` | the two emails a report goes out as; `senderText()`, `roleText()`, `agentText()` for the pages |
| `vault.ts` | `vaultWhere()`, `vaultKeeper()`, `keptVaultWhere()`, `vaultViewer()`: who sees and who keeps a document; `vaultToken()`, `reserveUpload()`, `removeDocuments()`, `clearAbandonedDocuments()` |
| `vault-limits.ts` | `VAULT_LIMITS`, `VAULT_TYPES`, `VAULT_AUDIENCES`, `formatBytes()`: the vault's limits, read by the browser too |
| `mutual-aid.ts` | `mutualAidReader()`: who reads the skills directory and the list of local resources; `currentSkillListings()`: which entries of the directory exist for anyone; `readSkillInput()`, `readResourceInput()`; `SKILL_RATE_LIMIT`, `KEEPER_RATE_LIMIT` |
| `mutual-aid-limits.ts` | `SKILLS`, `isSkill()`, `MUTUAL_AID_LIMITS`, `PHONE_PATTERN`: no database, so the forms read it too |
| `audit-log.ts` | `audited()`: an admin's action and its entry in one transaction; `canReadAuditLog()`, `readAuditLog()`: who is shown what of the log; `readPostHistory()`: the log's lines about one post, for its print view; `auditWording()`, `newYorkTime()` |
| `account-input.ts` | `normalizeEmail()`, `boundedText()`, `passwordProblem()`, `ACCOUNT_LIMITS`, `USERNAME_PATTERN` |
| `passwords.ts` | `hashPassword()`, `passwordMatches()` |
| `password-reset.ts` | `createPasswordResetToken()`, `passwordResetLink()`, `sendPasswordResetLinks()`, `resetPassword()` |
| `notifications.ts` | `notifyNewPost()`, `notifyNewComment()`, `notifyStatusChange()`: who is emailed |
| `email.ts` | the Resend client, `escapeHtml()`, `wrapHtml()`, every template (`sendWelcomeEmail()` and the rest) |
| `after-response.ts` | `afterResponse()`: work done once the response is sent |
| `rate-limit.ts` | `enforceRateLimit()` (per client address), `enforceRateLimitFor()` and `callerKey()` (per account) |
| `uploads.ts` | `blobStoreHost()`, `uploadedImageUrl()`, `checkImageUrls()`: which image addresses are ours |
| `languages.ts` | `SUPPORTED_LANGS`, `LANG_CODES`, `RTL_LANGS`, `isSupportedLang()`, `LANG_COOKIE`: the one list of languages; imports nothing |
| `i18n.ts` | `translateUiStrings()`, `translateCached()`, `getEnglishContent()`; passes on the names of `languages.ts` |
| `ui-translation.ts` | `KEEP_PLACEHOLDERS`, `readUiTranslation()`: what the app and the prewarm script share about a translated set of interface strings |
| `get-lang.ts`, `get-app-strings.ts`, `get-admin-strings.ts` | the viewer's language and translated interface strings, server side |
| `translation-cache.ts` | the `tn_t_` keys a browser tab keeps translations under, and clearing them at sign-out in every open tab |
| `site-url.ts` | `getSiteUrl()` |
| `constants.ts` | `CONTENT_LIMITS`, `IMAGE_LIMITS`, `EMAIL_PATTERN`, `COOKIE_NAME`, `SESSION_DURATION_DAYS` |
| `db.ts` | the Prisma client singleton |
| `building-email.ts`, `nyc-records.ts` | a building's report address; links to NYC public records |
| `use-browser-value.ts`, `use-admin-context.ts` | client hooks |

## Prisma 7

- The client is generated into `src/generated/prisma/` (gitignored). Import from
  `@/generated/prisma/client`, not `@/generated/prisma` and not `@prisma/client`.
- A client needs the `PrismaPg` adapter; use the singleton, `prisma` from `@/lib/db`.
- `npm ci` and `npm run build` generate the client. `npx prisma migrate dev` does not:
  after a schema change run `npx prisma generate` as well, or the types are stale.
- The database URL comes from `prisma.config.ts`, not from the schema file.

## Accounts, sign-in and sessions

Two kinds of account. A **unit** is an apartment: one shared account per household. An
**admin** is a person with a role. A unit row outlives its households: when one leaves, the
door code is rotated, that account ends, and the next household starts another on the same
row ("A unit's account, and `since`").

- **Door code.** `GET /auth/[token]` (`src/app/auth/[token]/route.ts`) looks the unit up by
  `qrToken`, creates a session and redirects to `/dashboard`, or to `/register` if nobody
  has registered the unit yet. It is a Route Handler because a Server Component cannot set
  a cookie.
- **Registration.** `POST /api/register` gives the unit a name, email, username and
  password. Until then the unit has no session anywhere else: `getSession()` returns null
  for an unregistered unit, and only the registration flow sees it, through
  `getRegisteringUnit()`. A page sends a visitor without a session to `signedOutPath()`:
  `/register` for such a unit, `/` for anyone else.
- **Password.** `POST /api/auth/tenant` takes a username or an email. An email is tried
  against units, then against admins, so an admin can sign in there too.
  `POST /api/auth/admin` takes an admin's email. A password is checked even when no account
  matches (`passwordMatches()` compares against a decoy), so the answer takes as long.
- **Sessions.** A row in `sessions` and an `httpOnly` cookie, `tn_session`, for 30 days.
  Everything reads it through `getSession()`, which returns `{ type: "unit", unitId, unitLabel,
  buildingId, isRegistered, since }` or `{ type: "admin", adminId, email, role, buildingId,
  name }`. `since` is when the unit's present door code was issued, which is when the
  account that is signed in began. Expired rows are deleted each time anyone signs in.
- **Admins are created** by the seed (system admin, first tenant rep), by a system admin
  onboarding a building (`POST /api/admin/system/onboard`: its tenant rep), and by a tenant
  rep inviting a management rep (`POST /api/admin/invite-mgmt`). Invites email a temporary
  password.
- **Emails are stored in lowercase** and are unique: one per unit, one per admin. Every
  route that writes or looks up an account email goes through `normalizeEmail()`. The
  database refuses capitals (CHECK constraints `units_email_lowercase` and
  `admins_email_lowercase`, which exist only in the migration SQL because Prisma cannot
  express them). One address may belong to a unit and to an admin.
- **Passwords** are 8 to 128 characters when set (`passwordProblem()`), hashed with bcrypt
  through `hashPassword()`. Changing one (`PATCH /api/settings`) needs the current
  password and ends the account's other sessions. A unit's email also changes only with
  the current password: it is where reset links go.
- **Forgot password.** `POST /api/auth/forgot-password` answers the same for every
  well-formed address and does the work in `after()`. The link works once, for 60 minutes;
  only the SHA-256 hash of its token is stored (`password_reset_tokens`), and the token
  travels in the URL fragment. Never log a token or a link. A reset ends every session of
  the account.
- **Rotating a door code** (`POST /api/admin/units/[id]/rotate`) ends the account of the
  household that had the unit, in one `audited()` transaction: its sessions, name, email,
  username, password, preferences and reset links are deleted, and so are its drafts, with
  the translations made of them. `units.qr_token_created_at` moves to the start of the next
  account (`nextAccountStart()`), which is what puts everything that account alone could
  read out of the next household's reach. Once the response is out, the files the account
  kept in the vault are deleted (`clearAbandonedDocuments()`). Nothing else is deleted or
  rewritten: the unit's other posts, its comments and its reports stay with the unit, for
  whoever else could read them.

## Roles, and who may see what

| Who | Belongs to | May |
| --- | --- | --- |
| unit | one building | read its building's posts that are for the whole building, the posts that name it, and its own posts at every level; post at any level, comment, upload, send reports; change, post or delete its own drafts; read and mark the reports it sent; print its posts and sent reports as records; keep documents of its own in the vault and read the building's documents for tenants; read the skills directory and keep its own entry in it; read the list of local resources; read the building's audit log. What is a unit's own is its account's, not the apartment's: see "A unit's account, and `since`" |
| `tenant_rep` | one building | read the posts of its building that are for the whole building or for the tenant rep only, in every section; post (at those two levels), comment and send reports; post bulletins; moderate; manage sections and mark one tenant-only; see and rotate door codes; invite a management rep; see tenant names; read, mark and thread every sent report of the building; print posts and sent reports as records; keep the building's documents in the vault; read the skills directory and remove an entry from it; keep the list of local resources; read the building's audit log. It is never shown a draft, a post to named units or a unit's own document |
| `mgmt_rep` | one building | read the building's posts that are for the whole building, outside tenant-only sections, and comment on them; read the building's documents that were shared with management. It cannot post, send reports, moderate, manage sections, see or rotate door codes, open a print view, see a mutual-aid section, the skills directory or the list of local resources, or invite anyone, and is never given a tenant's name, which units have registered, a count that includes a post it may not open, any sign that a tenant-only section exists, a sent report, a count of them or a sign that one was sent, or any of the audit log |
| `system_admin` | no building | onboard buildings, review signup requests, and "enter" a building (`POST /api/admin/system/switch-building` stores it on the session), where it can do what a tenant rep can. With no building entered it reads the audit log entries that belong to no building, sees no sent report and has no vault |

**A post has one of four levels** (`posts.visibility`), chosen by its author when it is
written and fixed once it is posted:

| Level | Who sees it |
| --- | --- |
| `building` (the default; "public" until December 2026) | every unit and every admin of the building; a management rep only outside tenant-only sections |
| `admin_only` ("private" until December 2026) | the unit that wrote it, the tenant rep, a system admin. An admin's own post at this level: the tenant rep and a system admin |
| `units` | the unit that wrote it and the units it names (`post_recipients`). No admin of any role |
| `draft` | the unit that wrote it, until that unit posts it. No admin of any role |

- A unit may post at all four. A tenant rep or a system admin posts at `building` or
  `admin_only` (`postLevelsFor()`); a management rep posts nothing.
- A draft is changed, posted or deleted only by its unit (`PUT` and `DELETE
  /api/posts/[id]`). It takes no comments, sends no email and has no status. Posting it
  sets `created_at` to that moment: a post cannot be backdated.
- Once posted, a post's level, section and text never change. Do not add a route that
  changes a level: widening shows comments to people they were not written for.
- No admin sees a `units` post or a draft, so none can be moderated and no audit log entry
  can be about one.
- Every unit of a building can be named, by label, registered or not. Which units have
  registered is not shown to a unit. Whoever registers a named unit first reads the post.
- "The unit that wrote it" and "the units it names" are accounts: below.

**The post rule is one function: `postVisibilityWhere(viewer)` in
`src/lib/post-filters.ts`.** It returns a Prisma `where` that includes the building scope.
Every page, route, email and count that reads posts, or anything hanging off a post
(comments, images, translations), goes through it. To change who sees what, edit that
function and nothing else. Combine it with `AND`, never by spreading (both sides may use
`OR`):

```ts
where: { AND: [postVisibilityWhere(session), { sectionId }] }   // a list
where: { AND: [{ id }, postVisibilityWhere(session)] }           // one post, or null
where: { id, post: postVisibilityWhere(session) }                // a comment
```

- `canViewPost(viewer, postId)` asks the post rule about one post. Code with no session
  (the digest, notifications) builds a viewer per recipient:
  `{ type: "admin", role, buildingId }`, or for a unit
  `{ type: "unit", unitId, buildingId, since: unit.qrTokenCreatedAt }`.
- A post the caller may not see answers **404**, not 403: the caller is not told it exists.
- `canSeeTenantNames(viewer)` decides whether first names and registration status are
  loaded at all.
- Never include a whole unit row (`unit: true`): it carries `passwordHash`, `qrToken`,
  name, email and phone. Select the fields you show: `unit: { select: { label: true } }`.
- A role the rule does not know gets a management rep's view until it is given a rule.

**The rule for sections is `sectionVisibilityWhere(viewer)`, in the same file.** A section
marked tenant-only (`sections.tenant_only`) is for the tenant side: units, the tenant rep, a
system admin. A management rep gets no sign of it, and the post rule defers to this one, so
nothing in such a section reaches a management rep either. Every list of sections and every
lookup of one by id or slug goes through it:

```ts
where: { AND: [{ buildingId }, sectionVisibilityWhere(session)] }      // the list
where: { AND: [{ id: sectionId }, sectionVisibilityWhere(session)] }   // one, or null
```

- A management rep is answered for a tenant-only section exactly as for a section that does
  not exist: the same status and the same body. A route that refuses a management rep does
  it before it looks the section up.
- Never give a management rep a whole section row: `sortOrder` shows, by a gap, that a
  section is missing. Select the fields you show.
- Only the tenant side sets the flag (`PUT` and `POST /api/admin/sections`), inside
  `audited()`. Opening a tenant-only section is refused (409) while it holds a post at the
  level `building`: tenants wrote those on the promise that management could not read them.
- Wherever someone reads or writes in a tenant-only section, show `TenantOnlyNotice`
  (`src/components/tenant-only-notice.tsx`): it says who cannot read the section, and that
  the platform may still have to produce these records if a court orders it.

**A unit's account, and `since`.** A unit is an apartment; its account is one household's.
Rotating the door code ends the account, and whoever registers next starts another on the
same unit row. A unit as a viewer therefore carries `since`: `units.qr_token_created_at`,
the moment its present door code was issued. That column is set when a unit is created and
by the rotate route, and by nothing else. What only a unit's account may read is its own
from `since` on, and each rule says so itself:

| What is a unit's own | Rule |
| --- | --- |
| its posts at `admin_only`, `units` and `draft`, and the posts that name it | `postVisibilityWhere()`: created at or after `since` |
| the reports it sent | `reportVisibilityWhere()`: created at or after `since` |
| the details of a restricted audit log entry that concerns it | `readAuditLog()`: recorded at or after `since` |
| its documents in the vault | `vaultWhere()`: stored under this very `since` (`ownerSince`) |

- What other people could read is not touched by a rotation. The tenant rep and a system
  admin keep the unit's `admin_only` posts and its reports, the units a post was shared with
  keep it, and a post for the whole building stays one, under the unit's label: the next
  household sees those, and is emailed about a comment on one.
- `getSession()` fills `since` in, so a session fits every rule as it is. The types have no
  unit viewer without it (`PostViewer`, `ReportViewer`, `VaultViewer`): code that builds one
  by hand says which account is asking, `since: unit.qrTokenCreatedAt`, as
  `notifications.ts` does for each recipient.
- Never compare a date with `since` in a page or a route: ask the rule.
- A viewer whose `since` is missing or not a date is shown nothing that is a unit's own
  (`accountStart()`). Prisma drops a filter whose value is undefined, so without that check
  a forgotten `since` would show every account's rows.
- A kind of row added later that is a unit's own gets a line in its rule, a line in
  `nextAccountStart()` (`src/lib/auth.ts`) and a row in `tests/a8-rotation.test.ts`. That
  function dates the next account after everything the last one left, whatever the clocks
  of the servers that wrote those rows said: a row is dated to the millisecond by the
  server that writes it, and "now" alone would let a row of the same millisecond through.
- An audit log entry about something a unit's account wrote or sent names the unit
  (`unitId`) only while that account lasts ("Audit log").
- Known limit: a request of the old account that is already running while its door code is
  rotated can still write a row dated after the rotation. Closing that needs each writer
  to check, inside its own transaction, that its account still stands.

**Building scope.** Routes take the building from the session (`sessionBuildingId()`),
never from the request, and check that an id from the request belongs to it. A system
admin who has entered no building has `buildingId: null`; several admin routes read that
as "every building". Decide on purpose what a new route does in that case. A tenant rep or
management rep whose building was deleted gets no session.

**In a route:** call `getSession()`, answer 401 without one, 403 for a role that may not
(`session.role === "mgmt_rep"` is the usual check), 400 when a building is needed and
there is none. The `require…()` helpers in `auth.ts` throw instead of answering and no
route uses them. A route in which an admin changes or removes something does it inside
`audited()`: see "Audit log".

## Audit log

What an admin did, when, and in which role: the table `audit_log` (model `AuditLogEntry`),
written only through `src/lib/audit-log.ts`, which also decides what each reader is shown
of it. (`nextAccountStart()` reads the date of the newest entry about a unit, and shows
nothing.) The tenant side of a building reads it at `/audit-log`, to check what its admins
do with tenants' posts.

**A route in which an admin changes or removes something does it inside `audited()`.** The
work and its entries are one transaction: an entry that cannot be written undoes the
action, and an action that fails leaves no entry.

```ts
await audited(session, async (tx, record) => {
  await record({ kind: "post_deleted", postId: id });   // about a post, or a comment on it
  await tx.post.delete({ where: { id } });
});

await audited(session, async (tx, record) => {
  const section = await tx.section.create({ data });
  await record({ kind: "section_created", buildingId, subjectId: section.id, details: { section: section.name } });
});
```

- Make every change through `tx`. Call `record` once for each thing that changed, and not
  at all when nothing did (a status set to what it already was). The actor and the role
  are taken from the session.
- **About a post, or a comment on one:** pass `postId` and nothing about the building. The
  building, the author's unit and whether the details are restricted are read from the
  post, through `postVisibilityWhere()`, so record before deleting the post.
  `details.author` is filled in.
- **About anything else:** pass `buildingId`, read from the row acted on: never from the
  request, and not from the session either, because a system admin may have entered no
  building, or another one. `null` is for what belongs to no building. `unitId` is the unit
  an entry concerns; `restricted: true` keeps the details to that unit, the tenant rep and
  a system admin. Restrict whenever the details would tell the other units something they
  are not told elsewhere (a rotated door code says a unit has no registered tenant).
- **The unit an entry concerns is an account.** An entry about something a unit's account
  wrote or sent names the unit only while that account lasts: the thing's own rule is asked
  whether the unit, as it is now, is shown it. After a rotated door code it is not, and
  the entry names no unit, so that its restricted details are not for the household that
  lives there next. An entry about a post does this itself; `unitConcerned()` in
  `src/lib/reports.ts` does it for a report, and is the model for a later kind.
- **A kind is its string: there is no list to add it to.** A kind exists when the app's
  strings have `audit_kind_<kind>`: what happened, in words that name nothing ("Deleted a
  post"), because every reader of the log is shown it. A phase puts the string in its own
  file, `src/i18n/app/<phase>.en.json` (see "Translation"); the kinds recorded before Part
  B are in `app.en.json`. `AuditKind` is made from the keys of all those files, so
  `record()` with a kind that has no string does not compile.
  `audit_detail_<kind>` is optional: one line with `{names}` filled from `details`, shown
  to the readers who may see them. A value is text as someone typed it (a section's
  name), `{ code }` for a status or a role, worded by `audit_value_<code>`, or
  `{ unit: label }`.
- **Never in an entry:** a title, a body, a person's name, an email address, a phone
  number, a token. An entry cannot be removed, so it would keep what a deletion was meant
  to remove. A post's title is read from the post when the log is shown, through the
  visibility rule, and is gone when the post is.
- **Nothing updates or deletes an entry.** No code does, `tests/audit-log.test.ts` fails
  if any appears, and the database refuses both (trigger `audit_log_append_only`, which
  exists only in the migration SQL). The table has no foreign keys: an entry outlives the
  post, the unit, the admin and the building it names. `TRUNCATE` is not refused: the
  tests empty every table with it.

**Who reads it** is `canReadAuditLog()`: the units and the tenant rep of the building, and
a system admin who has entered it. A system admin who has entered no building reads the
entries that belong to no building, never every building's. A management rep, and any role
added later until it is added there, reads none: the page answers 404. `readAuditLog()`
gives every reader the time, the role and what happened. The details and the post's title
are for everyone when the entry is not restricted; otherwise for the unit concerned, the
tenant rep, a system admin, and anyone who may open the post now. The unit concerned is
given the details of what was recorded since its door code was issued (`since`): what was
recorded before that concerned the household that had the unit then. Which admin account
acted is stored (`actorId`) and shown to nobody. Times are shown in New York time
(`newYorkTime()`), whatever zone the server keeps.

| Kind | Recorded by |
| --- | --- |
| `post_deleted` | `DELETE /api/admin/posts/[id]`, `PATCH /api/admin/posts/[id]/moderate` (delete) |
| `post_status_changed`, `post_pinned`, `post_unpinned` | `PATCH /api/admin/posts/[id]`, `PATCH /api/admin/posts/[id]/moderate` |
| `comment_deleted` | `DELETE /api/admin/comments/[id]` |
| `role_granted` | `POST /api/admin/invite-mgmt` (a management rep), `POST /api/admin/system/onboard` (the new building's tenant rep) |
| `unit_qr_rotated` | `POST /api/admin/units/[id]/rotate`, recorded after the unit's new door code date is set: the household that registers next is told of it |
| `section_created`, `section_renamed`, `section_updated` | `POST /api/admin/sections`, `PUT /api/admin/sections` |
| `section_closed_to_management`, `section_opened_to_management` | `PUT /api/admin/sections` (the tenant-only flag set or cleared), `POST /api/admin/sections` (a section created tenant-only: after `section_created`) |
| `report_status_changed` | `PATCH /api/reports/[id]`, when an admin marks a report |
| `report_threaded`, `report_unthreaded` | `PATCH /api/admin/reports/[id]/thread` |
| `vault_document_deleted` | `DELETE /api/vault/[id]`, when an admin deletes a document of the building |
| `vault_audience_changed` | `PATCH /api/vault/[id]` |
| `building_entered`, `building_left` | `POST /api/admin/system/switch-building`, in the log of the building entered or left |
| `section_made_mutual_aid`, `section_mutual_aid_ended` | `POST /api/admin/sections`, `PUT /api/admin/sections` |
| `skill_listing_removed` | `DELETE /api/admin/skills/[id]` |
| `resource_added` | `POST /api/admin/resources` |
| `resource_changed` | `PUT /api/admin/resources/[id]` |
| `resource_removed` | `DELETE /api/admin/resources/[id]` |
| `signup_status_changed` | `PATCH /api/admin/system/signups`, in no building |

A new kind of entry about a post is not printed in the post's history until it is added
to `POST_HISTORY_KINDS` at the end of `src/lib/audit-log.ts`. Add it only if a paper that
leaves the building may say it.

Not recorded: a bulletin (the post is its own record, under the admin's role), an admin's
own notification settings and password, what a unit does with its own account, and the
accounts the seed creates. Sending a report (the report is its own record) and a unit
marking its own report (that is on the report's timeline). An upload to the vault, dropping
an upload nobody was shown, and what a unit does with its own documents or with its own
entry in the skills directory. The drafts a
rotation deletes: no admin is ever told that a unit has one. Signing out, or a session that
expires, inside a building leaves no `building_left`.

A route that records is tested for three things, with `tests/helpers/audit-log.ts`: the
action leaves exactly the entries it should, a refused attempt leaves none, and the action
is undone when its entry cannot be written. `tests/README.md` says how.

## Mutual aid

Three things for neighbours, none of them for a management rep.

- **A mutual-aid section** is a section with `mutualAid: true`. Its posts never get a status
  (`postColumns()` in `src/lib/post-input.ts`; the two routes in which an admin sets a
  status answer 409 for one), and the section page shows none and has no status filter. It
  is always tenant-only and never issue-tracking: the routes in
  `src/app/api/admin/sections/route.ts` refuse anything else (400 when one request asks for
  both, 409 when it asks for one and the stored section is the other), and so does the
  database (CHECK `sections_mutual_aid_kind`, which exists only in the migration SQL).
  Because it is tenant-only, `sectionVisibilityWhere()` hides it and everything in it from
  a management rep: there is no second rule. A section that holds a post with a status
  cannot become one. Ending mutual aid leaves the section tenant-only.
- **The skills directory** (`/mutual-aid/skills`, table `skill_listings`): what a household
  says it can help with. Opt-in, one entry a unit: skills from `SKILLS` and a note. Only
  the unit adds, changes or removes its entry (`PUT` and `DELETE /api/skills`, the unit
  taken from the session). An entry shows the unit's label and what the unit wrote; nothing
  else is read from `units`.
- **The list of local resources** (`/mutual-aid/resources`, table `local_resources`):
  businesses and services near the building, never people. Kept by the tenant rep and by a
  system admin who has entered the building (`/api/admin/resources`).

Rules:

- **Who reads both is `mutualAidReader(session)`** in `src/lib/mutual-aid.ts`: `"unit"`,
  `"keeper"` (tenant rep, system admin) or `null`. A management rep gets `null`, and so
  does a role added later until it is added there. The pages answer 404 for `null`. No page
  a management rep can open may read either table or count its rows.
- **An entry of the directory is a household's, not an apartment's.** It is stored with the
  unit's `qrTokenCreatedAt` (`ownerSince`), as a unit's vault documents are. A rotated door
  code changes that column and the entry is shown to nobody from then on; the rotate route
  deletes the row as well. Read entries only through `currentSkillListings(buildingId, id?)`,
  which applies it. Anything else that resets a unit's account must change
  `qrTokenCreatedAt` too.
- An admin can remove an entry of the directory, never add or change one. The removal is
  recorded with the unit's label, which every reader of the log could read in the
  directory, and never with the note or the skills.
- **Nothing of an entry of the list goes into the audit log, not even its name.** A name is
  free text, an entry of the log cannot be removed, and a name that turned out to be a
  person's would be kept for good.
- A website in the list is stored only if it is `http` or `https` and has no user name or
  password in it, as `new URL()` wrote it out. Every field is shown as text.
- A system admin who has entered no building is sent to `/admin/system` by the pages and
  answered 400 by the routes: there is no directory or list of every building.
- The sage look is `src/components/mutual-aid.module.css`. The site's `.btn`, `.card` and
  `.badge` are not in a cascade layer, so a Tailwind utility cannot restyle or hide them: a
  rule that goes with one of them names it (`:global(.btn).button`).
- Notes and entries are shown as written; `POST /api/translate` does not know them.

## Sent reports

A report emailed from `/send-report` is kept in `reports`, in one step with the send: the
row is written in a transaction that commits only once Resend has accepted the emails.

**Who sees a report is one function: `reportVisibilityWhere(viewer)` in
`src/lib/reports.ts`.** The unit that sent it, the tenant rep, and a system admin who has
entered the building. A management rep, another unit, and a system admin with no building
entered get nothing. It includes the building scope; combine it with `AND`, as the post
rule. Whoever may see a report may mark it.

- "The unit that sent it" is the account that did: a unit sees the reports it sent since
  its door code was issued ("A unit's account, and `since`"). The tenant rep keeps them all.
- A report the caller may not see answers **404**, on a page and in a route.
- `readReport(viewer, id)` gives one report with its timeline as that viewer is shown it,
  or null. Every page that shows a report reads it there.
- **A report is evidence.** Nothing edits its text or deletes it. The database refuses a
  change to the recipient, subject, message, time or building (trigger
  `reports_keep_what_was_sent`) and any change to a row of `report_status_changes` or
  `email_events`; the triggers exist only in the migration SQL. `tests/reports.test.ts`
  fails if code deletes a report or changes its history, and it reads comments too: under
  `src/`, do not write the names of the tables `email_events`, `report_links`,
  `report_threads` or `report_status_changes`, or of the audit log's own table.
- **Status:** `sent`; `opened`, set only by the tracking; `replied`, `resolved`,
  `unresolved`, marked by hand through `PATCH /api/reports/[id]`, where `sent` takes a mark
  back. Each mark is a row in `report_status_changes`. An admin's mark goes through
  `audited()`; a unit's mark on its own report does not.
- **Threads** group reports in the tenant rep's inbox (`PATCH
  /api/admin/reports/[id]/thread`). A unit is never shown a thread: it holds other
  senders' reports.
- **Tracking is for the recipient's email only.** It carries an image
  (`/r/o/[token]`) and wrapped links (`/r/l/[token]`). The sender and the tenant rep get
  separate copies with neither: never put anyone on CC of a report.
- **The two addresses under `/r/` are public.** They read one thing from the caller, the
  token; answer the same whether or not it exists; and redirect only to the address stored
  for a token when the report was sent. Only the SHA-256 of a token is stored.
- **Never store or log an IP address or a user-agent text** there. An event keeps the
  time, a region (`coarseRegion()`: country and state from Vercel's headers, read only
  when `VERCEL` is set) and a class (`agentClass()`). A request classed `automated` is
  kept and never counted as an open.
- If you print the tracking, print `report_tracking_note` with it: an open is not proof
  that a person read the email.

## Input rules the routes share

- Parse with `await request.json().catch(() => null)` and check the type of every field:
  bad input is a 400, never a 500. (Some older admin routes do not do this yet.)
- Lengths: `CONTENT_LIMITS` (title 200, post 10,000, comment 5,000) and `ACCOUNT_LIMITS`
  (name 100, phone 30, email 320), and `MUTUAL_AID_LIMITS` (a directory note 300; a
  resource's name 100, description 300, phone 30, address 200, website 500; 100 resources a
  building). They are enforced in the routes, not in the schema.
- Posts, comments and bulletins refuse text containing a NUL character with 400: Postgres
  cannot store it.
- An address someone typed is checked with `EMAIL_PATTERN` (one address, nothing that
  could add a second recipient or a display name).
- `language` must pass `isSupportedLang()`; `visibility` must be one of the levels the
  caller may post at (`postLevelsFor()`). `recipientUnitIds` is a list of unit ids of the
  caller's own building, sent with `visibility: "units"` and refused with any other level.
  A flag such as `tenantOnly` must be a boolean: `"true"` is refused.

## Rate limits

`src/lib/rate-limit.ts`, fixed windows held in memory. On Vercel that means per server
instance: a first line of defence, not a guarantee. Limits on signed-in callers are per
account (`enforceRateLimitFor(callerKey(session), …)`), so they follow the unit or admin
rather than the address. A refusal is a 429 with `Retry-After`.

| Route | Limit | Per |
| --- | --- | --- |
| `/api/auth/tenant`, `/api/auth/admin` | 10 per 15 minutes each | client address |
| `/api/auth/forgot-password` | 5 per 15 minutes; and 3 per hour, silently | client address; address asked about |
| `/api/auth/reset-password` | 10 per 15 minutes | client address |
| `/api/register` | 10 per hour | unit |
| `/api/settings` | 10 password checks per 15 minutes; 10 username or email changes per hour | account |
| `/api/posts` | 20 per hour | account |
| `/api/posts/[id]` (`PUT`: saving or posting a draft) | 60 per hour | unit |
| `/api/comments` | 60 per hour | account |
| `/api/upload` | 30 per 10 minutes | account |
| `/api/translate` | 300 per 5 minutes | account |
| `/api/send-report` | 10 per hour | account |
| `/api/reports/[id]` | 60 per hour | account |
| `/r/o/[token]`, `/r/l/[token]` | 120 per minute for both; and 30 recorded events per hour, silently; and 500 events kept, silently | client address; token; report (counted in the database) |
| `/api/vault/uploads` | 30 per hour | account |
| `/api/vault/[id]/complete` | 60 per hour | account |
| `GET /api/vault/[id]` | 120 per hour | account |
| `PUT /api/skills` | 30 per hour | unit |
| `/api/admin/resources`, `/api/admin/resources/[id]`, `/api/admin/skills/[id]` | 60 per hour, counted together | admin |
| `/api/admin/invite-mgmt` | 10 per hour | admin |
| `/api/building-signup` | 5 per hour; 3 confirmation emails per day | client address; inbox |

A new route that sends email, calls the translation model, creates an account or accepts
anonymous input gets a limit.

## Photos

- `POST /api/upload`: a signed-in caller, JPEG, PNG or WebP up to 10 MB. `sharp` resizes
  to at most 1920 px and re-encodes as JPEG; the file goes to the Blob store as
  `uploads/<time>-<name>-<random>.jpg`, public to whoever has the address. The random
  suffix is what keeps a private post's photo from being guessed.
- **The image rule.** A post or comment carries `imageUrls`, and `checkImageUrls()`
  accepts only `https` addresses under `uploads/` on this project's own Blob store, whose
  host `blobStoreHost()` works out from `BLOB_READ_WRITE_TOKEN`. At most 5 per post and 3
  per comment. The post page applies `uploadedImageUrl()` again when it renders, so an
  older row pointing elsewhere is not shown. Any other address would tell its owner the IP
  address of everyone who opens the post.
- Photos are shown with a plain `<img>`, not `next/image`, so they do not pass through the
  image optimizer. Each has a line-level eslint disable that says why.

## Print views

`/post/[id]/print` and `/reports/[id]/print` are records to take to a court or an agency:
a light sheet (`PrintRecord`, `src/components/print-record.tsx`) that the browser prints or
saves as a PDF. There is no PDF library.

- **Who gets one.** A post: whoever may read the building's admin log from inside the
  building and may open the post; `readPostHistory()` in `src/lib/audit-log.ts` asks both
  and returns null otherwise (404). A draft has none: nothing was posted. A report:
  whoever `readReport()` gives it to. A management rep gets neither, not even of a post it
  can read. The post's own page shows the link to the same people and to nobody else.
- **What is never on one:** a person's name (an admin is a role, a unit a label), who else
  may see the post (its level, the units it names, a tenant-only section), a photo's
  address, a report's thread, which unit printed it. What the person printing should be
  told and the paper should not say goes in `PrintRecord`'s `screenNote`.
- A record says what it lacks: photos it did not load, and that the history starts with
  the admin log.
- The text is printed as written, with the stored English version under it. Print pages
  do not use `TranslatedText`.
- **Styles** are in `src/components/print-record.css`, not `globals.css`. Next.js keeps a
  stylesheet loaded after navigation, so every rule there is tied to `.print-record` or to
  `:has(.print-record)`, and there is no `@page` rule. The app's navigation and footer are
  hidden on paper from that file: nothing in the layout knows about printing.
- A page test reads what a print page hands the sheet with
  `elementsNamed(page, "PrintRecord")[0]`: `building`, `address`, `printed`, `printedBy`,
  `screenNote`, and the sheet itself as `children`.

## Document vault

Files tenants keep: leases, letters, photos. One row each in `vault_documents`; the file is
in a private Blob store (`VAULT_READ_WRITE_TOKEN`), never the photo store. The page is
`/vault`, one for every role.

- **Who sees a document is one function: `vaultWhere(viewer)` in `src/lib/vault.ts`**, and
  who uploads and deletes is `keptVaultWhere(viewer)`. Build the viewer with
  `await vaultViewer(session)`. Combine with `AND`, as with posts.
- A unit's document (`unitId` set) is for that unit's account alone. No admin is shown it,
  told that it exists, or able to delete it: never add it to a count, a list or a log.
  `ownerSince` ties it to the account: it is the unit's `since` when the document was
  stored, and the rule shows a document only while the two are equal. After a rotated door
  code it is nobody's, and the rotate route has its file deleted
  (`clearAbandonedDocuments()`, after the response). Anything else that ever resets a
  unit's account must move `qr_token_created_at` too.
- A building's document has an audience: `reps`, `tenants` or `everyone`. A management rep
  sees `everyone` only. The tenant rep and a system admin who has entered the building keep
  them. The default is `reps`.
- A system admin with no building entered has no vault: decide nothing as "every building".
- A file is never reachable by an address. Reads go through `GET /api/vault/[id]`, which
  checks the rule and streams the bytes as a download. Never send `pathname` to a browser,
  and never put a document's title in an address, an audit entry or a log line.
- Uploads: `POST /api/vault/uploads` authorizes one file (type, size, room, a one-file
  client token), the browser puts it in the store, `POST /api/vault/[id]/complete` asks the
  store and only then sets `storedAt`. Limits are in `src/lib/vault-limits.ts`.
- A row is the only record of a file: hide a document (`removedAt`), then
  `removeDocuments()`, which deletes the file and then the row. Never delete a row yourself,
  and never add a relation that could cascade into the table.
- Always pass `vaultToken()` to the Blob client. Given no token it falls back to
  `BLOB_READ_WRITE_TOKEN`, the photo store. `vaultToken()` refuses a token for that store.
- Without the token the page says the vault is not set up and the routes that need the
  store answer 503.
- Never start the app with a made-up vault token to try a download: `get()` on a private
  blob goes to Vercel's servers whatever the local settings say.
- Tests: `tests/helpers/vault.ts` has the fake store and `createVaultDocument()`; its header
  has the two `vi.mock` calls to copy.

## Email and notifications

- Everything is sent through Resend. The templates are in `src/lib/email.ts` and go through
  one `deliver()`: one recipient per message, several messages in one batch call. It never
  throws and returns how many emails Resend accepted. Resend reports a refusal by
  returning `{ error }`, not by throwing: check it wherever the client is called directly.
- `src/lib/notifications.ts` decides who is told. Three rules hold for every notification:
  each recipient is put to `canViewPost()`; nobody is emailed about their own action; an
  email carries a title and a link, never the text of a post or comment. Units are named
  by label and admins by role.
  A post to named units is emailed to those units and says that it is for them; it is
  never forwarded to an admin or put in a digest. A draft is emailed to nobody until it is
  posted, and then once.
  A unit is asked as the account it is now (`since: unit.qrTokenCreatedAt`): after a
  rotated door code, the household that registers next is told nothing about a post the
  last one wrote for the tenant rep or for chosen units, and still hears of a comment on a
  post the unit wrote for the whole building.

  | Event | Recipients | Switch |
  | --- | --- | --- |
  | A unit posts | registered units of the building, except the author | `notifyNewPosts` |
  | An admin posts (a bulletin) | registered units of the building | `notifyBulletins` |
  | Any new post | the building's admins who turned forwarding on, for that section or all | `autoForwardPosts`, `autoForwardSections` |
  | A comment | the unit that wrote the post | `notifyComments` |
  | A status change | the unit that wrote the post | `notifyStatusChange` |
  | Weekly digest | the building's admins who turned it on | `notifyDigest` |

  Units set theirs in `/settings`; admins in `/admin/notifications`. A system admin
  belongs to no building and gets neither forwards nor a digest.
- **Send after the response:** `await afterResponse(() => notifyNewPost(post.id))`. Work
  that is started and not awaited can be cut off on a serverless platform.
- Every value interpolated into email HTML goes through `escapeHtml()`, link targets
  included. Links are built on `getSiteUrl()`.
- The weekly digest is `GET /api/cron/weekly-digest`, called by the `weekly-digest`
  schedule in `vercel.json` (Mondays 9:00, New York). It refuses every call unless the
  request carries `Authorization: Bearer <CRON_SECRET>`.
- A report (`/api/send-report`) goes out as one batch: the recipient's email, and a copy
  each for the sender and the tenant rep, every one with Reply-To set to the tenant rep and
  the sender. Nobody is on CC ("Sent reports").
- Without `RESEND_API_KEY`, `npm run dev` logs `[email] would send …` for each email that
  goes through `deliver()`. Reports and password reset emails use the client directly and
  log only that they were skipped. The Resend client honours `RESEND_BASE_URL`: with it and
  a made-up key on the dev server's command line, a hand test sends to a server of your own
  on localhost.
- All emails are in English.

## Translation

Ten languages: English, Spanish, Chinese, Russian, right-to-left Yiddish and Arabic,
French, Haitian Creole, Bengali and Korean. The list is `SUPPORTED_LANGS` in
`src/lib/languages.ts` and nowhere else: `tests/language.test.ts` fails when another file
names a language or lists two codes. That file imports nothing, so a Client Component and
the prewarm script can read it; server code may take the same names from `src/lib/i18n.ts`.
A language is added there, at the end: `label` is the English name the translation model is
told, `native` the name the picker shows. The viewer's language is the `tn_lang` cookie
(`getLang()`), set by `POST /api/set-language`. Bengali and Korean are drawn in the
reader's system font: the site's fonts do not have their letters, and `globals.css` asks
for a bold weight on headings in those two languages.

- **Interface strings** are three sets, in English: the app's, the admin pages' and the
  landing page's (`src/i18n/landing.en.json`). There are no files per language. A whole
  set is translated at run time by Claude (`translateUiStrings()`) and stored in the
  `translations` table under its name (`app`, `admin`, `landing`) and a hash of all of
  it, so changing any string re-translates that set once per language.
- **The app's and the admin pages' strings are each kept in several files**, which
  `src/i18n/strings.ts` puts together as `appStrings` and `adminStrings`: `app.en.json`
  followed by one file per phase in `src/i18n/app/`, and `admin.en.json` followed by one
  per phase in `src/i18n/admin/` (`b2-print.en.json` to `b14-messages.en.json`, each `{}`
  until its phase fills it). Phases that are worked on at the same time each have a file
  of their own, so that no two of them edit the same one. Everything reads the two objects
  from `strings.ts`, never a JSON file: `getAppStrings()`, `getAdminStrings()`, the
  `AppStrings` and `AdminStrings` types, the audit log, and
  `scripts/prewarm-translations.ts`, which has to translate exactly the object the app
  serves or its translations are stored under a hash the app never asks for.
- **Adding a string:** add the key to your phase's file in `src/i18n/app/` or
  `src/i18n/admin/` (a fix to something older goes where its strings already are).
  Nothing else needs editing: the types, both providers and the prewarm script follow.
  A key belongs to one file: `tests/interface-strings.test.ts` fails when a key is in two
  files of a set, or twice in one, and when a file in either folder is not listed in
  `strings.ts`. A phase that is not in the list adds its file there, named
  `b<number>-<name>.en.json`. Server components read a string with
  `const { t } = await getAppStrings()` or `getAdminStrings()`; client components with
  `useI18n()` or `useAdminI18n()`. Do not hard-code interface text. The app's strings,
  `src/i18n/app/` included, are sent to every visitor, so put nothing in them that only
  one role should read.
- **A `{name}` in a string** is a placeholder the code fills in. The prompt tells the model
  to keep each one, and `readUiTranslation()` (`src/lib/ui-translation.ts`) checks the
  reply: a string that lost, renamed, added or repeated one keeps its English text. Write
  placeholders as `{word}` and nothing else in braces. The app and the prewarm script read
  a reply with that one function, so the script stores what the app would. A stored
  translation is served as it is, without being checked again.
- **Posts and comments** are stored as written, with an English version in `titleEn` and
  `bodyEn` when the author's language is not English (`getEnglishContent()`, called when
  the post is created). Pages render them through `TranslatedText`, which asks
  `POST /api/translate` for `{ toLang, sourceType, sourceId }`. The route reads the text
  from the database through the visibility rule; it never translates text from the
  request. Results are cached in `translations` and in the tab's `sessionStorage` under
  `tn_t_…` keys, which signing out clears in every open tab. The key holds a short hash of
  the text, so a draft that was changed is translated again. `PUT` and `DELETE
  /api/posts/[id]` delete the translations stored for a draft's old text, and so does a
  rotation for the drafts it deletes. They are translations of what the viewer could read,
  posts for the tenant rep only included, so they are never kept in `localStorage`.
- A failed translation is never stored. Without `ANTHROPIC_API_KEY` the English or
  original text is shown.
- Error messages returned by routes are English only.
- The model ids are constants: `claude-haiku-5-5` in `src/lib/i18n.ts`,
  `claude-sonnet-5-5` in `scripts/prewarm-translations.ts`.

## Tests

[tests/README.md](tests/README.md) is the reference: read it before writing a test. In
short:

- Real Postgres, no mocks of the database. Each run drops a database named
  `<yours>_test`, rebuilds it from `prisma/migrations`, and fails if `schema.prisma`
  describes anything the migrations do not build. Only `localhost` is accepted.
- Route handlers are imported and called; pages are called as functions.
- `ANTHROPIC_API_KEY`, `RESEND_API_KEY`, `BLOB_READ_WRITE_TOKEN` and
  `VAULT_READ_WRITE_TOKEN` are forced empty. Nothing may leave the machine.
- **A new route or page that takes an id, or reads or writes inside a building, is asked
  about another building's rows.** A phase does that in its own file,
  `tests/<phase>-cross-building.test.ts`, with the two buildings and the checks in
  `tests/helpers/cross-building.ts`; `tests/cross-building.test.ts` covers what existed
  before Part B. What each role sees inside its own building is in
  `tests/post-visibility.test.ts`.
  What each kind of viewer sees at each level of a post is the table at the top of
  `tests/b5-visibility.test.ts`; what a management rep is given of a tenant-only section is
  `tests/b6-tenant-only.test.ts`. A new page or route that reads posts or sections is added
  to both.
- **What a unit is shown before and after its door code is rotated** is the table at the
  top of `tests/a8-rotation.test.ts`, with the reports, the audit log and the vault below
  it. A new kind of content that is a unit's own is added there.
- A unit viewer built by hand needs `since`: `unit.qrTokenCreatedAt`, from the row a
  factory returned. A unit's own content dated before that date is not shown to it, so a
  test that backdates a post backdates the unit's door code as well.
- A test that passed the first time has not shown that it can fail: break the rule it
  guards and watch it fail once.

## Migrations

- Change `prisma/schema.prisma`, then `npx prisma migrate dev --name <what_changed>`
  against your local database, then `npx prisma generate`. Commit the migration folder
  with the code that needs it.
- Never edit a migration that has been merged; add a new one.
- A migration must apply to an empty database and to one holding real rows. A migration
  that changes data should stop with a clear message, changing nothing, rather than guess
  (`20261219060000_lowercase_account_emails` is the model, tested in
  `tests/email-migration.test.ts` with `scratchDatabaseBefore()`).
- What Prisma cannot express (a CHECK constraint, for example) goes into the migration SQL
  by hand, with a comment in `schema.prisma`.
- **Migrations are written here and applied to production only by the maintainer**, with
  `npx prisma migrate deploy`. Never connect to a production database from a session.
  Say in the pull request which migrations it adds, whether they change data, and what to
  check first, so the entry can be added to `BLOCKERS.md`.

## Conventions

- **Branches.** Work happens on `phase-…` branches cut from `integration`, each with a
  draft pull request against `integration`. `vercel.json` turns Vercel deployments off for
  `integration`, `phase-*` and `claude/*`, because a preview may run with the production
  database. Rename a branch to `phase-…` before its first push. Nothing is merged to
  `main` or deployed by a session.
- `next dev` may rewrite `AGENTS.md`. Discard that before staging:
  `git checkout -- AGENTS.md`.
- **Browser-only values** (a cookie, `localStorage`, a DOM attribute) are read with
  `useBrowserValue()` (`src/lib/use-browser-value.ts`), not copied into state by an
  effect.
- **Styling.** Colours, type and the component classes (`.btn`, `.card`, `.badge` and
  their variants) are defined in `src/app/globals.css`. Reuse them before adding new ones.
- **Lint** reports nothing, and `npm run lint` fails on a warning as well as on an error.
  No rule is switched off in `eslint.config.mjs`. A disable is one line with its reason
  after `--`.
- **Signing in or out in the browser:** call `router.refresh()` after navigating. A
  layout is not rendered again on navigation, and the root layout reads the session to
  tell the footer which links the role can use (`footerLinks()` in
  `src/components/app-footer.tsx`).
- **Posts are attributed to units, never to people.** An admin's post shows the role, and
  the admin's name before it when the account has one.
- **Privacy defaults.** When a choice is open, take the more private one: answer the same
  whether or not an account exists, name nobody in an email to an unverified address, send
  a title and a link rather than the text.
- **Logs.** Prefix with the area in brackets (`[email]`, `[i18n]`, `[cron]`,
  `[notify]`, `[password-reset]`, `[tracking]`, `[vault]`). Never log a token, a password,
  a reset link, a document's name or, in production, an address.
- **Navigation.** The footer of the tenant pages holds four items, which is what fits a
  phone: four take 328 of 375 pixels. A new page is linked from the dashboard's header and,
  for admins, from `adminNavItems()` in `src/components/admin-nav.tsx`, whose row scrolls
  sideways where it does not fit. `buildBreadcrumb()` in `src/components/breadcrumb.tsx`
  names it. A link a role cannot use is not shown to that role.
- **Dialogs.** The site's top and bottom bars lie over a dialog. One with more than a few
  lines needs a height that ends between them and scrolls, as the rotate dialog on
  `/admin/units` has.
- **Things only the maintainer can do** (secrets, accounts, production data, Vercel
  settings, product decisions) go in the pull request under "Blockers for the maintainer".
  `BLOCKERS.md` is kept by the lead session; other sessions do not edit it.
- This repository is public. No secrets, local paths or real people's details in code,
  docs, commits or pull requests.

## Keeping the documents current

Each change updates the documents it makes false, in the same pull request:

| When you | Update |
| --- | --- |
| add, rename or remove an environment variable | `.env.example` (with a comment: what it does, what happens without it), the tables in `README.md`, and the "Environment" notes here if it has a catch |
| add or change an npm script or a command people run | "Commands" here and "Set up" in `README.md`; `.github/workflows/ci.yml` if CI should run it |
| add a service, a schedule or a deployment step | "Deploying" in `README.md`; report it in the pull request for `BLOCKERS.md` |
| add a migration | nothing here; report it in the pull request for `BLOCKERS.md` |
| add or change a role, or who may see or do what | `postVisibilityWhere()` first, then "Roles, and who may see what" here, and the role tests |
| add a kind of row that is a unit's own, or anything that resets a unit's account | its rule, `nextAccountStart()`, the table under "A unit's account, and `since`" here, and `tests/a8-rotation.test.ts` |
| add a rate limit, an input limit or a notification | the matching table here |
| record a new kind of admin action, or change who reads the audit log | the table and the rules under "Audit log" here |
| add a file to `src/lib/`, or a convention later sessions must follow | "Where things are" or "Conventions" here |
| change how tests are written or run | `tests/README.md` |
| ship a feature from `ROADMAP.md` | mark it shipped in `ROADMAP.md`, and add what a later session needs to know here |
| upgrade a dependency named under "Stack" | the version here |

Document what the code does. If the code and a document disagree, the code is right: fix
the document, or report the code.

Where a phase's own additions go, so that phases worked on at the same time do not edit
the same file:

| What | Where |
| --- | --- |
| Interface strings | the phase's file in `src/i18n/app/` and in `src/i18n/admin/` ("Translation") |
| Kinds of audit log entry | `audit_kind_<kind>` and `audit_detail_<kind>` in the phase's file in `src/i18n/app/` ("Audit log") |
| Checks against another building | `tests/<phase>-cross-building.test.ts`, on `tests/helpers/cross-building.ts` |
| Tests of routes that record in the audit log | the phase's own test file, on `tests/helpers/audit-log.ts` |
