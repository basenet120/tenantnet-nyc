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
src/proxy.ts              runs before the messages page and its route, and before nothing else
src/i18n/                 interface strings, English only; strings.ts puts the files together
src/generated/prisma/     generated client, gitignored
scripts/                  prewarm-translations.ts
tests/                    *.test.ts, helpers/, setup/
docs/messages-threat-model.md   who can and cannot read messages, and the protocol; kept current
```

`UI_OVERHAUL.md` and `docs/superpowers/` are the design notes and plan the project started
from in April 2026. Nobody keeps them current: do not read them as a description of the
code.

`src/lib/`:

| File | What it owns |
| --- | --- |
| `auth.ts` | `getSession()`, `accountTag()`, `getRegisteringUnit()`, `signedOutPath()`, `sessionBuildingId()`, `createUnitSession()`, `createAdminSession()`, `setSessionCookie()`, `deleteExpiredSessions()`; `sessionTokenHash()`: what the `sessions` table keeps of a cookie's token; `adminHome()`: the building an admin account's new session starts in; `nextAccountStart()`: when the account begins that a rotated door code starts |
| `permissions.ts` | `PERMISSIONS`: the closed list of what an admin may do; the three built-in roles; `permissionsFor()`: what a role on each side may hold; `resolveRole()`, `can()`, `onTenantSide()`, `holdsAll()`, `viewerFor()`, `accessOf()`, `roleStamp()`, `roleNameProblem()`. Imports nothing, so the browser reads it too. The only file that names a role |
| `roles.ts` | `membersOf()`, `membersWho()`, `ownMembership()`, `chosenRole()`: which role an admin account has in which building; `signature()`: what an admin's post or comment is signed with |
| `role-definitions.ts` | `defineRole()`, `changeRole()`, `deleteRole()`, `listRoles()`: the roles a system admin defines |
| `role-assignment.ts` | `mayGive()`, `giveRole()`, `changeRoleOf()`, `announceRole()`, `membersAndRoles()`, `INVITE_RATE_LIMIT`: giving an account a role in a building, changing it, taking it away |
| `role-wording.ts` | `roleText()`, `roleInEnglish()`: a role as a page or an email names it |
| `post-filters.ts` | `postVisibilityWhere()`, `canViewPost()`, `sectionVisibilityWhere()`, `canSeeTenantNames()`: who sees which post and which section; `accountStart()`: a unit viewer's `since`; `countedInEveryBuilding()`: what the system pages count, and nothing else may read |
| `post-input.ts` | `readPostInput()`, `postColumns()`, `postLevelsFor()`: what a request that writes a post may hold, checked once for `POST /api/posts` and `PUT /api/posts/[id]` |
| `reports.ts` | `reportVisibilityWhere()`, `canSeeReports()`, `readReport()`, `listReports()`, `listReportThreads()`, `markReport()`, `threadReport()`: who sees which sent report, and what may be done to one |
| `report-tracking.ts` | `newTrackingToken()`, `trackingTokenHash()`, `wrapLinks()`, `agentClass()`, `coarseRegion()`, `recordOpen()`, `recordClick()`: tracking of the recipient's copy of a report |
| `report-email.ts`, `report-wording.ts` | the two emails a report goes out as; `senderText()`, `agentText()` for the pages |
| `vault.ts` | `vaultWhere()`, `vaultKeeper()`, `keptVaultWhere()`, `vaultViewer()`: who sees and who keeps a document; `vaultToken()`, `reserveUpload()`, `removeDocuments()`, `clearAbandonedDocuments()` |
| `vault-limits.ts` | `VAULT_LIMITS`, `VAULT_TYPES`, `VAULT_AUDIENCES`, `formatBytes()`: the vault's limits, read by the browser too |
| `mutual-aid.ts` | `mutualAidReader()`: who reads the skills directory and the list of local resources; `currentSkillListings()`: which entries of the directory exist for anyone; `readSkillInput()`, `readResourceInput()`; `SKILL_RATE_LIMIT`, `KEEPER_RATE_LIMIT` |
| `mutual-aid-limits.ts` | `SKILLS`, `isSkill()`, `MUTUAL_AID_LIMITS`, `PHONE_PATTERN`: no database, so the forms read it too |
| `public-page.ts` | `readPublicPage()`: everything a visitor of a building's public page is told; `readPublicPageSettings()`, `setPublicPage()`: the admin page, opening and closing; `MIN_SHOWN` |
| `governance.ts` | the association and the boards: `meetingWhere()`, `motionWhere()`, `committeeWhere()`, `officeWhere()`, `figureWhere()`, `weighedUnitWhere()`: who reads what; `governanceOf()`: a building's mode, or null for whoever is not told; `governanceKeeper()`, `boardKeeper()`: who writes; `modeWhileWriting()`; `readInput()`, `GOVERNANCE_RATE_LIMIT` |
| `governance-limits.ts` | modes, offices, choices, majorities, `GOVERNANCE_LIMITS`: imports nothing, so the forms read it too |
| `votes.ts` | `outcomeOf()`, `hasQuorum()`, `isCarried()`: quorum and majority, in whole numbers only |
| `motions.ts` | `openMotion()`, `castVote()`, `closeMotion()`, `listMotions()`, `readMotion()` |
| `meetings.ts`, `committees.ts`, `weights.ts`, `figures.ts` | the rest of the association and the boards: input, lists and what a page shows |
| `governance-page.ts` | `openGovernancePage()`: what every page under `/governance` starts with |
| `new-york-time.ts` | a time typed as New York's, and a day without a time; `newYorkDay()`: a date in the reader's language; `newYorkTime()`: a moment |
| `messages.ts` | the server's side of messages, and the only file that touches their five tables: `mayMessage()`, `messageTag()`: for whom they exist; `askerOf()`, `peopleOf()`, `messageWhere()`: what a browser of an account is given; `take()`: storing one; `endMessages()`, `removeOtherBrowsers()`, `removeBrowsersWith()`, `clearOldMessages()`: how they end |
| `hpke.ts`, `message-crypto.ts` | what locks and opens a message, with Web Crypto and nothing else: HPKE (RFC 9180), `seal()`, `open()`, `padded()`, `safetyNumber()`. Bytes in, bytes out |
| `message-client.ts` | `messageClient()`: what a browser believes of what the site tells it, what it writes and what it shows. No DOM, so the tests run it |
| `message-store.ts` | the only file that touches IndexedDB: the keys of a browser and what its owner accepted; `secretsUnder()`, `forgetUnder()` for the settings page |
| `message-limits.ts` | `MESSAGE_LIMITS`, `MESSAGES_PATH`, `MESSAGES_API`: imports nothing, so both sides read it |
| `page-pictures.ts` | `dropPictures()`: the header with which an answer makes Safari drop the pictures it keeps of pages it has left; imports nothing |
| `audit-log.ts` | `audited()`: an admin's action and its entry in one transaction; `canReadAuditLog()`, `readAuditLog()`: who is shown what of the log; `readPostHistory()`: the log's lines about one post, for its print view; `auditWording()`; passes on `newYorkTime()` |
| `account-input.ts` | `normalizeEmail()`, `boundedText()`, `passwordProblem()`, `ACCOUNT_LIMITS`, `USERNAME_PATTERN` |
| `passwords.ts` | `hashPassword()`, `passwordMatches()`; `limitPasswordGuesses()`: how often a signed-in account may be asked for its own password, wherever that is |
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
| `translation-cache.ts` | the `tn_t_` keys a browser tab keeps translations under, and clearing them at sign-out in every open tab; `onSignOutElsewhere()`: another tab signed out; `onOtherAccountElsewhere()`: another tab has somebody else signed in |
| `leave-on-sign-out.ts` | `leaveOnSignOut()`: what an open tab does then; `isPublicPage()`: which pages stay; `leave()` |
| `site-url.ts` | `getSiteUrl()` |
| `constants.ts` | `CONTENT_LIMITS`, `IMAGE_LIMITS`, `EMAIL_PATTERN`, `COOKIE_NAME`, `SESSION_DURATION_DAYS` |
| `db.ts` | the Prisma client singleton |
| `building-email.ts`, `nyc-records.ts` | a building's report address; links to NYC public records |
| `use-browser-value.ts`, `use-admin-context.ts` | client hooks |
| `page-title.ts` | `titled()`, `adminTitled()`: the title of a page, in the reader's language; that of no page for whoever the page refuses, which is `refuses()` |

## Prisma 7

- The client is generated into `src/generated/prisma/` (gitignored). Import from
  `@/generated/prisma/client`, not `@/generated/prisma` and not `@prisma/client`.
- A client needs the `PrismaPg` adapter; use the singleton, `prisma` from `@/lib/db`.
- `npm ci` and `npm run build` generate the client. `npx prisma migrate dev` does not:
  after a schema change run `npx prisma generate` as well, or the types are stale.
- The database URL comes from `prisma.config.ts`, not from the schema file.

## Accounts, sign-in and sessions

Two kinds of account. A **unit** is an apartment: one shared account per household. An
**admin** is a person, with a role in each building the account belongs to ("Roles and
permissions"). A unit row outlives its households: when one leaves, the door code is
rotated, that account ends, and the next household starts another on the same row ("A
unit's account, and `since`").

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
  matches (`passwordMatches()` compares against a decoy), so the answer takes as long. An
  admin account that has no role in any building is answered 403 at both, once its password
  was right, and gets no session.
- **Sessions.** A row in `sessions` and an `httpOnly` cookie, `tn_session`, for 30 days.
  The cookie holds the token; the row holds only its SHA-256 (`sessions.token_hash`,
  `sessionTokenHash()`), so nothing that reads the table can be used to sign in. Whatever
  looks a session up by the cookie hashes it first; never store or compare the token
  itself. Everything reads the session through `getSession()`, which returns `{ type: "unit", unitId, unitLabel,
  buildingId, isRegistered, since }` or `{ type: "admin", adminId, email, role, buildingId,
  name, side, permissions }`. `since` is when the unit's present door code was issued, which
  is when the account that is signed in began. Expired rows are deleted each time anyone
  signs in.
- **An admin's session is in one building**, and is the role the account has there: its
  `side` and its `permissions`, read from the database on every request, so a role that
  was changed or taken away a moment ago is already not this one. Only that building's
  membership is read. `role` says which role it is, for a page or a record to name
  (`roleStamp()`); nothing decides by it. An admin other than a system admin has a session
  only in a building where it has a role: with the role taken away, or the building
  deleted, `getSession()` returns null. A new session starts in the building the account
  has had a role in longest (`adminHome()`); a system admin's starts in none.
- **Admins are created** by the seed (system admin, first tenant rep), by a system admin
  onboarding a building (`POST /api/admin/system/onboard`: its tenant rep), and by whoever
  gives roles in a building (`POST /api/admin/members`, and `POST /api/admin/invite-mgmt`
  for a management rep). An invitation emails a temporary password. An address that has an
  admin account already never gets a second one: the account is given a role in one more
  building, and keeps its password and its name.
- **Emails are stored in lowercase** and are unique: one per unit, one per admin. Every
  route that writes or looks up an account email goes through `normalizeEmail()`. The
  database refuses capitals (CHECK constraints `units_email_lowercase` and
  `admins_email_lowercase`, which exist only in the migration SQL because Prisma cannot
  express them). One address may belong to a unit and to an admin.
- **Passwords** are 8 to 128 characters when set (`passwordProblem()`), hashed with bcrypt
  through `hashPassword()`. Changing one (`PATCH /api/settings`) needs the current
  password and ends the account's other sessions, and its messages in every other browser
  ("Messages"). A unit's email also changes only with the current password: it is where
  reset links go.
- **Forgot password.** `POST /api/auth/forgot-password` answers the same for every
  well-formed address and does the work in `after()`. The link works once, for 60 minutes;
  only the SHA-256 hash of its token is stored (`password_reset_tokens`), and the token
  travels in the URL fragment. Never log a token or a link. A reset ends every session of
  the account, and its messages in every browser.
- **Rotating a door code** (`POST /api/admin/units/[id]/rotate`) ends the account of the
  household that had the unit, in one `audited()` transaction: its sessions, name, email,
  username, password, preferences and reset links are deleted, and so are its drafts, with
  the translations made of them, and its messages: the browsers they were read in, and every
  copy those had. `units.qr_token_created_at` moves to the start of the next
  account (`nextAccountStart()`), which is what puts everything that account alone could
  read out of the next household's reach. Once the response is out, the files the account
  kept in the vault are deleted (`clearAbandonedDocuments()`). Nothing else is deleted or
  rewritten: the unit's other posts, its comments and its reports stay with the unit, for
  whoever else could read them.

## Roles, and who may see what

| Who | Belongs to | May |
| --- | --- | --- |
| unit | one building | read its building's posts that are for the whole building, the posts that name it, and its own posts at every level; post at any level, comment, upload, send reports; change, post or delete its own drafts; read and mark the reports it sent; print its posts and sent reports as records; keep documents of its own in the vault and read the building's documents for tenants; read the skills directory and keep its own entry in it; read the list of local resources; read the building's audit log; turn messages on, and then write to the other units and the tenant reps of the building that did the same. What is a unit's own is its account's, not the apartment's: see "A unit's account, and `since`" |
| `tenant_rep` | one building | read the posts of its building that are for the whole building or for the tenant rep only, in every section; post (at those two levels), comment and send reports; post bulletins; moderate; manage sections and mark one tenant-only; see and rotate door codes; give admin accounts a role in the building, change it and take it away (`/admin/admins`), which includes inviting a management rep; see tenant names; read, mark and thread every sent report of the building; print posts and sent reports as records; keep the building's documents in the vault; read the skills directory and remove an entry from it; keep the list of local resources; read the building's audit log; write to a unit and be written to by one ("Messages"), as one of the two sides. It is never shown a draft, a post to named units, a unit's own document, or that a unit writes messages to anybody else |
| `mgmt_rep` | one building | read the building's posts that are for the whole building, outside tenant-only sections, and comment on them; read the building's documents that were shared with management. It cannot post, send reports, moderate, manage sections, see or rotate door codes, open a print view, see a mutual-aid section, the skills directory or the list of local resources, or invite anyone, and is never given a tenant's name, which units have registered, a count that includes a post it may not open, any sign that a tenant-only section exists, a sent report, a count of them or a sign that one was sent, any of the audit log, or any sign that there are messages |
| `system_admin` | no building | onboard buildings, review signup requests, define roles (`/admin/system/roles`), and "enter" a building (`POST /api/admin/system/switch-building` stores it on the session), where it can do what a tenant rep can. With no building entered it reads the audit log entries that belong to no building, and is given no post, no unit or door code, no sent report and no vault: entering a building is recorded in that building's log, and nothing of a building is read around it. It takes no part in messages, in no building: for it they do not exist |

These three are the built-in roles. A system admin can define others, and one admin account
can have a role in several buildings: "Roles and permissions" has what a role is made of,
and what an admin whose role is none of the three is shown.

**A post has one of four levels** (`posts.visibility`), chosen by its author when it is
written and fixed once it is posted:

| Level | Who sees it |
| --- | --- |
| `building` (the default; "public" until December 2026) | every unit and every admin of the building; an admin on the management side only outside tenant-only sections |
| `admin_only` ("private" until December 2026) | the unit that wrote it, and the building's admins whose role holds `read_rep_posts`: the tenant rep, a system admin. An admin's own post at this level: those admins |
| `units` | the unit that wrote it and the units it names (`post_recipients`). No admin of any role |
| `draft` | the unit that wrote it, until that unit posts it. No admin of any role |

- A unit may post at all four. An admin posts at `building` with the permission `post`, and
  at `admin_only` with `read_rep_posts` as well (`postLevelsFor()`): the tenant rep and a
  system admin hold both. No role on the management side can hold either, so a management
  rep posts nothing.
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
  (the digest, notifications) builds a viewer per recipient: for an admin
  `viewerFor(member.role, buildingId)`, from the members `membersOf(buildingId)` lists, or
  for a unit `{ type: "unit", unitId, buildingId, since: unit.qrTokenCreatedAt }`.
- A post the caller may not see answers **404**, not 403: the caller is not told it exists.
- `canSeeTenantNames(viewer)` decides whether first names and registration status are
  loaded at all.
- Never include a whole unit row (`unit: true`): it carries `passwordHash`, `qrToken`,
  name, email and phone. Select the fields you show: `unit: { select: { label: true } }`.
- The rule asks which side an admin is on before it asks what the role holds. A viewer
  whose side is missing or unknown gets what the management side gets, and an admin viewer
  with no building gets nothing, a system admin included: it enters a building first
  (`POST /api/admin/system/switch-building`), which the building's audit log records.
- The system pages count posts in every building at once, which the rule cannot give
  them. They ask `countedInEveryBuilding(session)`, in the same file: the posts a system
  admin would be shown in each building once inside it. It is for a number and for nothing
  else, and `tests/a11-no-building.test.ts` fails when a file other than the three that
  count names it. A building's system page lists its recent posts only for a session that
  has entered that building.

**The rule for sections is `sectionVisibilityWhere(viewer)`, in the same file.** A section
marked tenant-only (`sections.tenant_only`) is for the tenant side: units, and the admins
whose role is on that side (the tenant rep, a system admin). An admin on the management
side gets no sign of it, whatever its role holds: the side alone decides. The post rule
defers to this one, so nothing in such a section reaches the management side either. Every
list of sections and every lookup of one by id or slug goes through it:

```ts
where: { AND: [{ buildingId }, sectionVisibilityWhere(session)] }      // the list
where: { AND: [{ id: sectionId }, sectionVisibilityWhere(session)] }   // one, or null
```

- An admin on the management side is answered for a tenant-only section exactly as for a
  section that does not exist: the same status and the same body. A route that refuses one
  does it before it looks the section up.
- Never give the management side a whole section row: `sortOrder` shows, by a gap, that a
  section is missing. Select the fields you show.
- Only an admin whose role holds `manage_sections` sets the flag (`PUT` and
  `POST /api/admin/sections`), inside `audited()`; no role on the management side can hold
  it. Opening a tenant-only section is refused (409) while it holds a post at the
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
| its messages | `askerOf()` and `peopleOf()`: the account that writes them was made under this very `since` (`ownerSince`) |
| its seat on a motion, its office, its seat on a committee | `castVote()`: the seat was made for this very `since` (`account_since`); `householdsIn()`: the office or seat was stored under it (`ownerSince`) |

- What other people could read is not touched by a rotation. The admins who read them (the
  tenant rep, a system admin) keep the unit's `admin_only` posts and its reports, the units
  a post was shared with keep it, and a post for the whole building stays one, under the
  unit's label: the next household sees those, and is emailed about a comment on one.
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
admin who has entered no building has `buildingId: null`. That is never "every building"
for anything tenants wrote or for a unit: `GET /api/admin/units` answers 400, the rotate
route finds no unit, and every route that reads a post finds none. One older route still
reads it so: `PUT /api/admin/sections` changes a section of any building by its id, and
records it in that building's log. A new route refuses (400), as the vault, the reports
and mutual aid do; a new page sends such a visitor to `/admin/system`. Every other
admin has a session only in a building where it has a role: one whose role was taken away,
or whose building was deleted, gets none.

**In a route:** call `getSession()`, answer 401 without one, 403 for an admin whose role
does not hold what the route needs (`!can(session, "moderate")`: "Roles and permissions"),
400 when a building is needed and there is none. Never compare `session.role` with
anything. The `require…()` helpers in `auth.ts` throw instead of answering and no route
uses them. A route in which an admin changes or removes something does it inside
`audited()`: see "Audit log".

## Roles and permissions

What an admin may do in a building is the role its account has there: a side of the
building, and a set of permissions. `src/lib/permissions.ts` defines all of it and is the
only file that names a role: `tests/b7-permissions.test.ts` fails when another file under
`src/`, `prisma/` or `scripts/` writes `"tenant_rep"`, `"mgmt_rep"` or `"system_admin"`.
A rule or a route asks for a permission, never for a role.

**A permission** is one entry of `PERMISSIONS`. The list is closed: text from a request or
from a stored row that is not on it is refused or not read, never taken for a permission
(`isPermission()`). Each is worded for people by the app string
`audit_value_permission_<code>`, which the page where roles are defined and the audit log
show.

| Permission | What it opens | A role may hold it |
| --- | --- | --- |
| `comment` | commenting on the posts it can read; uploading a photo | on either side |
| `post` | writing posts and bulletins for the whole building | on the tenant side |
| `read_rep_posts` | reading the posts written for the tenant rep only; with `post`, writing at that level | on the tenant side |
| `moderate` | pinning, setting a status, deleting posts and comments | on the tenant side |
| `tenant_names` | tenants' first names, and which units have registered | on the tenant side |
| `door_codes` | seeing, printing and rotating door codes | on the tenant side |
| `manage_sections` | adding and changing sections; marking one tenant-only or mutual aid | on the tenant side |
| `reports` | sending reports; reading, marking and threading every report of the building | on the tenant side |
| `keep_vault` | every document of the building: reading, adding, deleting, choosing its audience | on the tenant side |
| `audit_details` | the restricted details of the audit log | on the tenant side |
| `mutual_aid` | the skills directory and the list of local resources: reading both, removing an entry, keeping the list | on the tenant side |
| `public_page` | the building's public page: seeing what it would show, opening it, closing it | on the tenant side |
| `association` | calling meetings, publishing minutes, putting motions to a vote and closing them, the voting rules, offices and committees | on the tenant side |
| `board` | calling and reading a board's closed sessions; what each unit's vote weighs; the building's figures | on the tenant side; no built-in role holds it |
| `messages` | writing messages to a unit, and being written to by one | on the tenant side; the system admin does not hold it |
| `assign_roles` | giving admin accounts a role in the building, changing it, taking it away | on the tenant side |
| `manage_buildings` | onboarding buildings, signup requests, entering any building | never: the system admin's alone |
| `define_roles` | defining roles | never: the system admin's alone |

**A role** is on one side and holds some of these.

- Three are **built in**: `system_admin` (tenant side, all but `board` and `messages`),
  `tenant_rep` (tenant side, all a building has to give but `board`) and `mgmt_rep`
  (management side, `comment`).
  They are in the code (`BUILT_IN_ROLES`, and `builtIn` in each permission's entry), not in
  a table, so nothing can change or remove them. Which account is a system admin is
  `admins.is_system_admin`; such an account has no role in any building and is given none.
- A system admin **defines** others: rows of `roles` (`name`, `side`, `permissions`).
- An admin account has **one role in each building it belongs to**: a row of
  `admin_memberships`, which names a built-in role by its key (`built_in`) or a defined one
  (`role_id`), never both (CHECK `admin_memberships_one_role`), and holds the email
  switches the account has in that building. `membersOf(buildingId)` lists a building's
  accounts with their roles, `membersWho(buildingId, permission)` those that hold one.

**The wall.** Every role is on the tenant side or on the management side, the landlord's,
for good. A role on the management side holds nothing that reaches what tenants keep from
management, whoever defines it and however. It is refused in five places, each of which
would do alone:

1. `permissionsFor("management")` is the list of what such a role may hold, which the form
   offers and the routes accept: `comment`, and nothing else.
2. `resolveRole()` reads a stored role's permissions through that list: what a row holds
   beyond it is not read.
3. `can()` checks the side before the permission: a viewer on the management side is
   refused everything else, whatever it carries.
4. The rules that guard tenants' content ask the side first, before any permission:
   `postVisibilityWhere()`, `sectionVisibilityWhere()`, `vaultWhere()`,
   `canReadAuditLog()`.
5. The database refuses to store it (CHECK `roles_management_side`) and refuses to move a
   role to the other side (trigger `roles_keep_their_side`). Both exist only in the
   migration SQL.

**Fail closed.** A viewer, a role or a stored row that is missing, malformed or names
something this code does not know is `NO_ROLE`: the management side, with no permissions.
What an admin is shown with no permission at all is therefore one of two floors:

- **On the management side**, or with a side the code does not know: the building's posts
  that are for the whole building, outside tenant-only sections, and the building's
  documents that were shared with management. That is what a management rep reads today.
- **On the tenant side**: what any unit of the building is shown at the level of the
  building, and nothing that is one household's. The posts for the whole building in every
  section, tenant-only ones included; the documents for tenants and for everyone; the audit
  log without its restricted details; the print view of a post it can open. No names, no
  door codes, no reports, no skills directory or list of resources, and no posts for the
  tenant rep: each needs its permission.

**In a rule or a route** ask `can(viewer, "<permission>")`, or `onTenantSide(viewer)` where
the side alone decides. A session is such a viewer as it is. Code with no session makes one
with `viewerFor(member.role, buildingId)`. `session.role` is a name to show or to record,
and nothing may decide by it.

**Defining roles** is for `define_roles`, which only a system admin holds:
`/admin/system/roles`, `GET` and `POST /api/admin/system/roles`, `PUT` and `DELETE
/api/admin/system/roles/[id]`, in `src/lib/role-definitions.ts`. Everyone else is answered
401, as by the other system routes.

- A role stays on the side it was defined on (400). A permission its side may not hold, a
  permission that is the system admin's alone and text that is no permission are refused
  (400), never dropped.
- A name (`roleNameProblem()`) is one line of at most 60 characters, taken by no other role
  whatever the letter case (409), not what a built-in role is called, and never like a
  code: not lowercase letters, digits and underscores only (CHECK `roles_name_not_a_code`).
  That is what keeps a name apart from a built-in role's key wherever a role is recorded.
  It names an office, never a person: the audit log keeps it for good, on every entry the
  role acted in. A name that holds an email address is refused; nothing can tell that one
  is a person's, so the page where it is typed says so.
- A role somebody holds is not removed (409; the database refuses too, `ON DELETE
  RESTRICT`). A change that would leave a building with nobody who can give roles is
  refused (409).
- A built-in role is not a row: asking to change or remove one finds nothing (404).

**Giving roles** is for `assign_roles`, in the building the session is in: `/admin/admins`,
`GET` and `POST /api/admin/members`, `PATCH` and `DELETE /api/admin/members/[id]` (the id
is the membership's), and `POST /api/admin/invite-mgmt`, in `src/lib/role-assignment.ts`.

- Nobody gives a role that holds more than their own, and nobody changes or takes away the
  role of an account that holds more than they do: `mayGive()` (403).
- A role that holds `board` is given, changed and taken away by a system admin alone, who
  does not hold it: `mayGive()` asks for `define_roles` there. A board member cannot make
  another one. `messages` is not the system admin's either, and it gives and takes away a
  role that holds it all the same: a building needs its tenant rep.
- Nobody changes or takes away their own role (403).
- A building is never left with nobody who can give roles (409).
- An account has one role in a building (409 for a second), and a system admin's account
  is given none (409).
- An account of another building is not found (404). A system admin gives roles in the
  building it has entered, never in every one (400 with none).
- An address with no account gets one, and is emailed a temporary password. An address that
  has an account keeps it and has one more building; the two are answered alike.
- Taking a role away deletes the account's sessions in that building. The account stays,
  with whatever role it has elsewhere; with none anywhere it cannot sign in.
- An admin's messages end with its role in the building, with a change to a role that does
  not hold `messages`, and when that permission is taken from the role (`endMessages()`).
- No email is sent when a role is changed or taken away.
- Known limit: a request that is already running when a role is changed or taken away
  finishes with the role it was read with. The next request has the new one, or no session.

**Several buildings.** A session is in one building at a time. `GET /api/admin/buildings`
lists the buildings an account has a role in (every building, for a system admin), and
`POST /api/admin/system/switch-building` puts the session in another one of them: the
switcher in the admin navigation, shown to an account with more than one. Anything else
(a building it has no role in, one that does not exist, no building) is answered 401.
Nothing crosses from one building to another: only the membership of the session's building
is read, so an account that is a tenant rep in one building and on the management side of
another is, in the second, on the management side and nothing more. Its email switches are
the membership's, one set for each building.

**A role in a record.** What outlives a role names it as `roleStamp()` wrote it at that
moment: the key of a built-in role, or the name a defined one had. `audit_log.actor_role`,
`reports.sender_role` and `report_status_changes.marked_by` hold that, and so do
`posts.author_role` and `comments.author_role`, with `author_side` beside them: an admin's
post or comment is signed when it is written (`...signature(session)` in the row a route
creates), and goes on saying who wrote it after the role is renamed, changed or taken
away. `roleText(stamp, t, side)` words a stamp for a page and `roleInEnglish()` for an
email: a built-in role by its string, a defined role by its name, and a defined role on the
management side as "Name (management)", whatever it is called.

**Adding a permission**, for a feature that some admins should have and others not:

1. One entry in `PERMISSIONS`: `holds: "tenant side"`, and in `builtIn` the built-in roles
   that hold it (`system_admin` and `tenant_rep`, if a tenant rep should). Nothing changes
   for anyone until something asks for it.
2. Its words, `audit_value_permission_<code>`, in the phase's file in `src/i18n/app/`: what
   it allows, as the tick box on the roles page says it.
3. `can(session, "<code>")` in the route, and in the rule if it reads tenants' content,
   after the side.
4. A line for it in the lists at the top of `tests/b7-permissions.test.ts`, which fail
   until it is there, a row in the table of `tests/b7-rules.test.ts`, and a row in the
   table above.

- There is nothing to migrate. A defined role does not hold a new permission until a system
  admin ticks it, and a code that is removed from the list is no longer read from the rows
  that still hold it.
- A permission the management side may hold too is `holds: "either side"`. It is then
  offered to roles on both sides, so it must reach nothing tenants keep from management.
  The CHECK `roles_management_side` lists what a row on that side may store, so it needs a
  migration that extends the constraint as well.
- A feature for a kind of admin that does not exist yet (an officer, a board member, a
  read-only property manager) needs no code for the role: a system admin defines it. A
  fourth built-in role would need an entry in `BUILT_IN_ROLES`, its `role_<key>` and
  `audit_value_<key>` strings, and a migration that extends the CHECK
  `admin_memberships_built_in`.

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
- **The role that acted is written as it was called at that moment** (`actorRole`, by
  `roleStamp()`): the key of a built-in role, or the name a defined role had. An entry is
  never changed, so it reads the same after the role is renamed or removed, and an entry
  written before roles could be defined reads as it always did. A role named in the
  details is written the same way, by `roleValue(stamp)`.
- **About a post, or a comment on one:** pass `postId` and nothing about the building. The
  building, the author's unit and whether the details are restricted are read from the
  post, through `postVisibilityWhere()`, so record before deleting the post.
  `details.author` is filled in.
- **About anything else:** pass `buildingId`, read from the row acted on: never from the
  request, and not from the session either, because a system admin may have entered no
  building, or another one. `null` is for what belongs to no building. `unitId` is the unit
  an entry concerns; `restricted: true` keeps the details to that unit and to the admins
  whose role holds `audit_details` (the tenant rep, a system admin). Restrict whenever the
  details would tell the other units something they are not told elsewhere (a rotated door
  code says a unit has no registered tenant).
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
  visibility rule, and is gone when the post is. An entry about an admin account's role
  names the role and never the account: which account it was is `subjectId`, which no
  reader is shown.
- **Nothing updates or deletes an entry.** No code does, `tests/audit-log.test.ts` fails
  if any appears, and the database refuses both (trigger `audit_log_append_only`, which
  exists only in the migration SQL). The table has no foreign keys: an entry outlives the
  post, the unit, the admin and the building it names. `TRUNCATE` is not refused: the
  tests empty every table with it.

**Who reads it** is `canReadAuditLog()`: the units of the building and its admins on the
tenant side (the tenant rep, a system admin who has entered it, a defined role on that
side). A system admin who has entered no building reads the entries that belong to no
building, never every building's. An admin on the management side reads none, whatever its
role holds: the page answers 404. `readAuditLog()` gives every reader the time, the role
and what happened. The details and the post's title are for everyone when the entry is not
restricted; otherwise for the unit concerned, an admin whose role holds `audit_details`
(the tenant rep, a system admin), and anyone who may open the post now. The unit concerned is
given the details of what was recorded since its door code was issued (`since`): what was
recorded before that concerned the household that had the unit then. Which admin account
acted is stored (`actorId`) and shown to nobody. Times are shown in New York time
(`newYorkTime()`), whatever zone the server keeps.

| Kind | Recorded by |
| --- | --- |
| `post_deleted` | `DELETE /api/admin/posts/[id]`, `PATCH /api/admin/posts/[id]/moderate` (delete) |
| `post_status_changed`, `post_pinned`, `post_unpinned` | `PATCH /api/admin/posts/[id]`, `PATCH /api/admin/posts/[id]/moderate` |
| `comment_deleted` | `DELETE /api/admin/comments/[id]` |
| `role_granted` | an address with no admin account is given one, with a role: `POST /api/admin/members`, `POST /api/admin/invite-mgmt` (a management rep), `POST /api/admin/system/onboard` (the new building's tenant rep) |
| `role_added` | the same three routes, when the address has an admin account already: the account is given a role in one more building |
| `role_changed`, `role_removed` | `PATCH /api/admin/members/[id]`, `DELETE /api/admin/members/[id]` |
| `role_defined`, `role_deleted` | `POST /api/admin/system/roles`, `DELETE /api/admin/system/roles/[id]`, in no building |
| `role_renamed`, `role_permission_added`, `role_permission_removed` | `PUT /api/admin/system/roles/[id]` (and `POST`, one `role_permission_added` for each permission of a new role), in no building and again in every building where an account holds the role: there it is what an admin of the building may now do, or no longer |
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
| `public_page_opened`, `public_page_closed` | `PUT /api/admin/public-page` |
| `signup_status_changed` | `PATCH /api/admin/system/signups`, in no building |
| `governance_mode_changed` | `PUT /api/admin/system/buildings/[id]/mode`, in the building's log |
| `voting_rules_changed` | `PUT /api/admin/governance/rules` |
| `meeting_called`, `meeting_changed`, `meeting_removed`, `minutes_published`, `minutes_corrected` | `/api/admin/governance/meetings` and the routes under it |
| `closed_session_called`, `closed_session_changed`, `closed_session_removed`, `closed_session_minutes_published`, `closed_session_minutes_corrected` | the same routes, for a closed session. Shown to holders of `board` only |
| `motion_opened`, `motion_closed` | `POST /api/admin/governance/motions/[id]/open` and `/close` |
| `office_recorded`, `office_vacated` | `PUT` and `DELETE /api/admin/governance/offices/[office]` |
| `committee_added`, `committee_changed`, `committee_removed` | `/api/admin/governance/committees` and `/[id]` |
| `weight_changed` | `PUT /api/admin/governance/weights`, one for each unit changed; the details are restricted |
| `figure_added`, `figure_changed`, `figure_removed` | `/api/admin/governance/figures` and `/[id]` |

A new kind of entry about a post is not printed in the post's history until it is added
to `POST_HISTORY_KINDS` at the end of `src/lib/audit-log.ts`. Add it only if a paper that
leaves the building may say it.

Not recorded: a bulletin (the post is its own record, under the admin's role), an admin's
own notification settings and password, what a unit does with its own account, and the
accounts the seed creates. Sending a report (the report is its own record) and a unit
marking its own report (that is on the report's timeline). An upload to the vault, dropping
an upload nobody was shown, and what a unit does with its own documents or with its own
entry in the skills directory. A unit's vote, and a draft of a motion or of minutes. The drafts a
rotation deletes: no admin is ever told that a unit has one. Anything about messages, and
that a rotation or a role ended some: nobody is told that a unit writes any. Signing out, or
a session that expires, inside a building leaves no `building_left`. An account going from
one building it has a role in to another (the building switcher): it is no visitor there, its
role in the building is in the log from the day it was given, and it can read the building
whenever it signs in. A system admin has a role in no building, so its coming and going is
recorded.

A route that records is tested for three things, with `tests/helpers/audit-log.ts`: the
action leaves exactly the entries it should, a refused attempt leaves none, and the action
is undone when its entry cannot be written. `tests/README.md` says how.

## Mutual aid

Three things for neighbours, none of them for the management side.

- **A mutual-aid section** is a section with `mutualAid: true`. Its posts never get a status
  (`postColumns()` in `src/lib/post-input.ts`; the two routes in which an admin sets a
  status answer 409 for one), and the section page shows none and has no status filter. It
  is always tenant-only and never issue-tracking: the routes in
  `src/app/api/admin/sections/route.ts` refuse anything else (400 when one request asks for
  both, 409 when it asks for one and the stored section is the other), and so does the
  database (CHECK `sections_mutual_aid_kind`, which exists only in the migration SQL).
  Because it is tenant-only, `sectionVisibilityWhere()` hides it and everything in it from
  the management side: there is no second rule. A section that holds a post with a status
  cannot become one. Ending mutual aid leaves the section tenant-only.
- **The skills directory** (`/mutual-aid/skills`, table `skill_listings`): what a household
  says it can help with. Opt-in, one entry a unit: skills from `SKILLS` and a note. Only
  the unit adds, changes or removes its entry (`PUT` and `DELETE /api/skills`, the unit
  taken from the session). An entry shows the unit's label and what the unit wrote; nothing
  else is read from `units`.
- **The list of local resources** (`/mutual-aid/resources`, table `local_resources`):
  businesses and services near the building, never people. Kept by the admins whose role
  holds `mutual_aid`: the tenant rep, and a system admin who has entered the building
  (`/api/admin/resources`).

Rules:

- **Who reads both is `mutualAidReader(session)`** in `src/lib/mutual-aid.ts`: `"unit"`,
  `"keeper"` (an admin whose role holds `mutual_aid`: the tenant rep, a system admin) or
  `null`. No role on the management side can hold that permission, so a management rep
  gets `null`, and so does an admin on the tenant side whose role does not hold it. The
  pages answer 404 for `null`. No page the management side can open may read either table
  or count its rows.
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

## Public pages

`/building/[slug]` is read by anyone on the internet, the landlord and the landlord's lawyer
included, without signing in. A building has one while `buildings.public_slug` is set: null,
the default, is closed. An admin whose role holds `public_page` opens and closes it at
`/admin/public-page`.

- **Everything the page says is decided in `src/lib/public-page.ts`.** `readPublicPage(slug)`
  returns an object of type `PublicPage`, and the page and its preview draw that object and
  read nothing else. To put something on the page, add it there, and first ask what it tells
  the landlord about one household or about how organized the building is. Never on it: a
  post or its title, a unit's label, a name, who has registered, a report, a document, the
  management company's name.
- **What is counted goes through the post rule**, as an admin on the management side with no
  permission: a post management cannot read moves no number.
- **A number below `MIN_SHOWN` (5) is not shown, zero included**, and a building with fewer
  apartments has no page. Give no total or average: a hidden number could be worked out from
  it. An issue is counted from the day after it was posted, New York time.
- **Closed is 404, whatever the reason.** Never opened, closed again and never there are
  answered alike. Whether a page is open is asked of the database on every request; only the
  numbers are kept, for a minute, in memory.
- **Buildings are listed together** when their `management_company` is the same but for
  letter case and spacing, and each has its own page open. A building whose page is closed is
  not mentioned anywhere.
- City records are links only, those the app generated, on `nyc.gov`. The page asks no
  outside service for anything.
- The page is `noindex` and its link preview names only the site: both would outlive closing.
- Tests: `tests/b12-public-page.test.ts`, `tests/b12-cross-building.test.ts`.

## Associations and boards

What a building's tenants, or its owners, decide together: `/governance` and the pages under
it. A building has one mode (`building_governance.mode`): none, `association`, `coop` or
`condo`. Only a system admin sets it (`PUT /api/admin/system/buildings/[id]/mode`).

- **No mode, no feature:** every page answers 404, every route refuses, and nothing says that
  there could be one. Going back to none hides everything and deletes nothing.
- **An association never becomes a board, or a board an association,** once the building has
  an open meeting or a motion of the other kind, drafts included (409): management reads some
  of what a board does, and tenants wrote an association's minutes on the promise that it does
  not. Each meeting and motion stores the mode it was made in, and the rules show only those of
  the present one. Co-op and condo may change into each other.

**Who reads what is in `src/lib/governance.ts`,** one function for each table, in the shape
of `postVisibilityWhere()`: it includes the building and the mode, and asks the side before
the permission. Combine it with `AND`. What a viewer may not see answers 404.

| What | Units, and admins on the tenant side | Management side, in a board mode only |
| --- | --- | --- |
| an open meeting, its agenda and published minutes | yes | yes |
| a closed session, and any sign of one | holders of `board` only | no |
| a draft motion or draft minutes | holders of `association` only (`board`, in a closed session) | no |
| a motion open for voting | yes | no |
| a closed motion | yes | only one of an open meeting: the outcome and how many units voted what |
| how each unit voted (roll call, once closed) | yes | no |
| offices, committees, voting rules, figures | yes | no |
| what each unit's vote weighs | holders of `board`; on a roll call, everyone, for the units that have voted; a unit, its own; a change of one, in the audit log, the unit and holders of `audit_details`; on a draft motion, holders of `association` the totals and which units have none | no, not even as a total |

In association mode the management side is told nothing at all, not the mode.

**Votes.**

- Opening a motion freezes its text, its rules and its voters: a row of `motion_seats` for
  each registered unit, with its label, its weight and its account (`account_since`). The
  result is worked out from those and from nothing current. A rotated door code leaves the
  seat, and the household that comes next cannot vote in it.
- Only a unit votes, once: unique on `motion_votes.seat_id`. A vote cannot be changed.
  Voting and closing both lock the motion's row (`lockMotion()`), so no vote lands after the
  count.
- Everyone who voted counts for the quorum; yes and no are the votes cast; a tie fails; no
  quorum is no decision. `votes.ts` works in whole numbers (`bigint`, weights times 10,000).
  Never use a float there.
- **Anonymous:** `motion_votes` keeps that a unit voted, with no choice and no time, and
  `motion_tallies` keeps only sums; the tally is not shown to anyone before the motion is
  closed. Never add to either anything that could join them, and never log a vote. A motion
  whose units have unequal weights cannot be opened as anonymous (409): the sums would tell.
  Whoever runs the database could still work a vote out while the motion is open, from two
  copies of it or from its own record of changes. The page says so; do not promise more.
- Closing is final. The database refuses to change an opened motion's text, a closed motion,
  its seats, its votes, published minutes, and whether a meeting is a closed session
  (triggers, only in the migration SQL). A correction to minutes is one more row, shown under
  the original.

**Closed sessions** are for holders of `board`, whom no built-in role is. Their audit log
kinds start with `closed_session_`, and `readAuditLog()` leaves those lines out for anyone
else. A new kind about one starts the same way. Never count one, name one in a refusal, or
attach a motion to one. The page says that whoever runs the platform's database could still
read them; do not promise more.

**Offices and committee seats** name a unit and grant nothing. They belong to the household:
stored with `ownerSince`, and read only through `householdsIn()`. An office's history is the
audit log. **Weights** (`unit_weights`: whole shares for a co-op, a `Decimal` percentage for a
condo) belong to the apartment and stay after a rotation. **Figures** are integer cents,
typed in by the board. Text someone wrote is shown as written: `POST /api/translate` does not
know it.

## Sent reports

A report emailed from `/send-report` is kept in `reports`, in one step with the send: the
row is written in a transaction that commits only once Resend has accepted the emails.

**Who sees a report is one function: `reportVisibilityWhere(viewer)` in
`src/lib/reports.ts`.** The unit that sent it, and the admins of the building whose role
holds `reports`: the tenant rep, and a system admin who has entered the building. No role
on the management side can hold that permission: a management rep, another unit, an admin
on the tenant side without it, and a system admin with no building entered get nothing. It
includes the building scope; combine it with `AND`, as the post rule. Whoever may see a
report may mark it, and an admin sends one with the same permission.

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
  bad input is a 400, never a 500. `tests/a11-bad-input.test.ts` sends the older admin
  routes a body that is not JSON, and every field with a value of the wrong kind: a new
  field of one of them gets a line there.
- An id from the address reaches a route handler decoded, so `%00` arrives as a NUL
  character, which Postgres cannot look up. `next.config.ts` keeps such an address, and
  one whose percent-escapes cannot be decoded at all (`/post/%E0%A4%A`, which Next.js
  itself answers with a bare 500), from every page and route with a part in brackets: an
  `afterFiles` rewrite sends it to the address that leads nowhere, for the site's 404.
  `tests/a11-undecodable.test.ts` holds its pattern against `decodeURIComponent()`; that
  the build answers 404 is checked by hand. An id from a body or a query is still checked
  by its route.
- Lengths: `CONTENT_LIMITS` (title 200, post 10,000, comment 5,000) and `ACCOUNT_LIMITS`
  (name 100, phone 30, email 320), and `MUTUAL_AID_LIMITS` (a directory note 300; a
  resource's name 100, description 300, phone 30, address 200, website 500; 100 resources a
  building), and `GOVERNANCE_LIMITS` (titles 200, an agenda or a motion 10,000, minutes
  30,000, a committee's name 60, a figure's name 100; 30 committees and 500 figures a
  building). They are enforced in the routes, not in the schema. `MESSAGE_LIMITS` (a text
  1,000; 5 browsers an account; 500 messages to one account): the server cannot see how long
  a text is, so the browser enforces that one, and every envelope has one size.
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
| `/api/settings` | 10 password checks per 15 minutes, counted together with those of `/api/messages`; 10 username or email changes per hour | account |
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
| `PUT /api/admin/public-page` (opening; closing is never refused) | 30 per hour | admin |
| `/api/admin/governance/…` | 120 per hour, counted together | admin |
| `/api/governance/motions/[id]/vote` | 60 per hour | unit |
| `/api/messages` | 600 looks per 15 minutes; 120 messages, 10 browsers added and 60 other changes per hour | account |
| `/api/admin/invite-mgmt`, `POST /api/admin/members` | 10 per hour, counted together | admin |
| `PATCH` and `DELETE /api/admin/members/[id]` | 60 per hour, counted together | admin |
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
  and returns null otherwise (404), and for a draft: nothing was posted. A report:
  whoever `readReport()` gives it to. The management side gets neither, not even of a post
  it can read. The post's own page shows the link to the same people and to nobody else.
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
- A building's document has an audience: `reps`, `tenants` or `everyone`. The management
  side sees `everyone` only. The admins whose role holds `keep_vault` (the tenant rep, and a
  system admin who has entered the building) see them all and keep them. An admin on the
  tenant side without it reads `tenants` and `everyone`, as a unit does, and keeps nothing.
  The default is `reps`.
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

## Messages

Private messages between two accounts of a building, at `/messages`: two units, or a unit and
an admin whose role holds `messages`. The browser that writes one locks it for each browser
that may read it. The server stores locked text and has no key.

**[docs/messages-threat-model.md](docs/messages-threat-model.md) is the reference:** who can do
what, the protocol byte by byte, what every column tells. A change to the code that makes a
sentence there false changes the sentence in the same commit, and so with the
`messages_know_…` strings, which tell tenants the same in plain words.

- **Do not call messages "end-to-end encrypted", and do not compare them with Signal,** in the
  interface or anywhere else. The program that opens them comes from the server each time the
  page is loaded, so whoever controls the site can read them by changing it. The page says so
  before the first message and on a line that stays.
- **For whoever takes no part they do not exist.** `mayMessage(session)` is who does: a unit,
  and an admin whose role holds the permission. For anybody else who is signed in,
  `src/proxy.ts` marks the request and `next.config.ts` sends it to an address that leads
  nowhere, so that `/messages` and `/api/messages` answer what a made-up address answers. The
  page and the route refuse by themselves as well. A 403, a redirect or a title would tell.
- **Two functions in `src/lib/messages.ts` are the rule:** `messageWhere(me, other?)`, which
  messages there are, and `peopleOf(me)`, which accounts, with which keys. Both hold the
  building. `me` is not a session but a browser of an account (`askerOf()`): a door code
  gives a session, and reading takes the secret of a browser that was added with the
  password. An id from a request is looked for in these two and nowhere else.
- **No other file touches the five tables** (`message_accounts`, `message_browsers`,
  `sealed_messages`, `sealed_envelopes`, `message_blocks`): no list, count, digest, print view
  or script. `tests/b14-messages.test.ts` fails if one names them, if a file that is not on
  its list imports from `messages.ts`, and if a table has a column that the threat model does
  not explain.
- **The text stays in the page's memory.** It goes into no storage, address, title, log or
  error, and to no route: no translation, no search, no draft on the server, no preview. A
  message is shown as text; an address in it is not a link.
- **A block never changes which rows there are**, only that the envelopes of whoever blocked
  are empty. Whoever is blocked would find out by a row that is missing. Ask of every new
  refusal, count and deletion what it tells the writer.
- **Whatever ends an account, a role or its password** calls `endMessages()` or
  `removeOtherBrowsers()` in its own transaction, as the rotate route, `role-assignment.ts`,
  `role-definitions.ts`, `password-reset.ts` and the settings do.
- **Signing out** turns messages off in that browser unless the person says otherwise: the
  settings page sends its secrets with `POST /api/auth/logout` and then forgets the keys. A
  second button that signs out has to do the same.
- **Browsers keep pictures of pages they have left** and show them while a finger swipes back,
  after a sign-out too. So the page is drawn empty before it is left, and takes a new step in
  the history when messages end (`end()` in `src/components/messages.tsx`), which throws away
  what was ahead. Every answer that signs out or ends messages in the browser that asks carries
  `dropPictures(request)`.
- **What a browser believes is decided in `src/lib/message-client.ts`.** A key, a name or an
  account it has not accepted is news: nothing is written to it, and nothing it wrote is
  shown, until somebody has answered. Never let one through because the server says so.
- **The page has a policy of its own** (`src/proxy.ts`): scripts with the request's nonce,
  connections to this site. It is entered and left by whole page loads, so a link to it is
  `<a href={MESSAGES_PATH}>`, never a `<Link>`. A component used there may load nothing from
  elsewhere. The rest of the site has no policy.
- Every request is a `POST` to one address with what is asked in the body: a path or a query
  would be in the hosting company's logs.
- A message is deleted after 30 days: whenever somebody sends one, and by the weekly job.
- Web Crypto needs `https`, or `localhost`: the page does not work at a machine's address in
  the local network.
- Tests: `tests/b14-crypto.test.ts` (test vectors of the two RFCs, every field changed),
  `b14-browser` (a site that lies, a connection that breaks), `b14-messages` (the server's
  rules), `b14-ends`, `b14-page`, `b14-visitors` and `b14-cross-building`, on
  `tests/helpers/messages.ts`. No test runs `src/components/messages.tsx` or
  `src/lib/message-store.ts`: after a change to one of them, use the page by hand in two
  browser profiles, on the production build, and in the Safari of an iPhone or its simulator:
  what it shows while a finger swipes slowly back or forward no test can see.

## Email and notifications

- Everything is sent through Resend. The templates are in `src/lib/email.ts` and go through
  one `deliver()`: one recipient per message, several messages in one batch call. It never
  throws and returns how many emails Resend accepted. Resend reports a refusal by
  returning `{ error }`, not by throwing: check it wherever the client is called directly.
- `src/lib/notifications.ts` decides who is told. Three rules hold for every notification:
  each recipient is put to `canViewPost()`; nobody is emailed about their own action; an
  email carries a title and a link, never the text of a post or comment. Units are named
  by label and admins by the role their post or comment was signed with (`author_role`),
  a defined role on the management side as "Name (management)".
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
  belongs to no building and gets neither forwards nor a digest. An admin's switches are
  kept with the role it has in a building (`admin_memberships`; `ownMembership(session)`
  for the building the session is in): an account with a role in two buildings has two
  sets, and is forwarded and sent, for each building, what its role there may read.
- **A new message** is not one of these events. `sendMessageNotice()` tells an account that
  asked for it on the messages page (off until then), at most once a day, that there is one,
  and never from whom.
- **Send after the response:** `await afterResponse(() => notifyNewPost(post.id))`. Work
  that is started and not awaited can be cut off on a serverless platform.
- Every value interpolated into email HTML goes through `escapeHtml()`, link targets
  included. Links are built on `getSiteUrl()`.
- The weekly digest is `GET /api/cron/weekly-digest`, called by the `weekly-digest`
  schedule in `vercel.json` (Mondays 9:00, New York). It refuses every call unless the
  request carries `Authorization: Bearer <CRON_SECRET>`. The same call deletes messages that
  are too old (`clearOldMessages()`), whether or not there is a digest to send.
- A report (`/api/send-report`) goes out as one batch: the recipient's email, and a copy
  each for the sender and the tenant rep, every one with Reply-To set to the tenant rep and
  the sender. Nobody is on CC ("Sent reports"). "The tenant rep" here is one account: of
  those whose role in the building holds `reports`, the one that has had its role longest
  (`membersWho()`).
- An account given a role is told by one email: `sendMgmtRepInvite()` or
  `sendAdminInvite()` with a temporary password for a new account, `sendRoleAddedEmail()`
  for an account that existed. It names the role and the building, never who gave it.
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
- Messages are never translated: the translation model would have to read them.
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
- **What a system admin is given before it has entered a building** is
  `tests/a11-no-building.test.ts`: no unit, no door code, no post by a list or by an id,
  and the counts of the system pages. A new route or page that reads tenants' content, or
  a unit, is asked there as a system admin with no building.
- **What a unit is shown before and after its door code is rotated** is the table at the
  top of `tests/a8-rotation.test.ts`, with the reports, the audit log and the vault below
  it. A new kind of content that is a unit's own is added there.
- A unit viewer built by hand needs `since`: `unit.qrTokenCreatedAt`, from the row a
  factory returned. A unit's own content dated before that date is not shown to it, so a
  test that backdates a post backdates the unit's door code as well.
- An admin viewer built by hand is a side and permissions, not a role's name:
  `adminViewer("tenant_rep", buildingId)` (`tests/helpers/viewers.ts`) for a built-in
  role, `viewerFor(role, buildingId)` for another.
- **What each permission opens, and nothing else,** is the table in
  `tests/b7-rules.test.ts`, asked of the rules and the routes with roles that hold one
  permission, all but one, or none, and with a role on the management side that carries
  everything. A new permission is added to it, and to the lists at the top of
  `tests/b7-permissions.test.ts`, which also fails when a file outside
  `src/lib/permissions.ts` names a built-in role.
- **That a tenant rep, a management rep and a system admin are answered as before roles
  could be defined** is `tests/b7-unchanged.test.ts`: it asks every page and route as each
  kind of visitor and compares the answers with records written on the code before phase
  B7. It runs only when asked, `B7_WALK=check npx vitest run tests/b7-unchanged.test.ts`,
  and is worth running after a change to who may see or do what. Its header says when a
  record may be written again.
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
  `tests/email-migration.test.ts` with `scratchDatabaseBefore()`). A file that tests a
  migration is named `…migration.test.ts`: those are slow, and are run after the others
  when the suite is run in parts.
- What Prisma cannot express (a CHECK constraint, for example) goes into the migration SQL
  by hand, with a comment in `schema.prisma`.
- **Migrations are written here and applied to production only by the maintainer**, with
  `npx prisma migrate deploy`. Never connect to a production database from a session.
  Say in the pull request which migrations it adds, whether they change data, and what to
  check first, so the entry can be added to `BLOCKERS.md`.

## Accessibility

Audited against WCAG 2.2 A and AA in December 2026 (phase B13), with axe-core, by keyboard and by
eye, in Chromium on a Mac. Nobody has used the site with a screen reader yet, so nothing on
the site or in these documents may say that it complies. The pull request of the phase has the
result for each criterion.

`tests/b13-accessibility.test.ts` checks what can be read from the source and from the drawn
HTML: contrast, names, labels, headings, titles, languages. Add each new page to its table. A
page drawn in the browser is read as the server sends it, before it has loaded anything: of
`/settings` that is its heading and "Loading". What it cannot see is below.

- **`<main>` is in the root layout**, with the skip link. A page does not draw one. It has one
  `<h1>`, and its headings go down one level at a time.
- **Every page has a title:** `export const generateMetadata = titled("<key>")`
  (`src/lib/page-title.ts`). A page drawn in the browser gets it from a `layout.tsx` beside it.
  A title names the kind of page, never a post, a report or a document: a browser keeps titles.
- **A page that calls `notFound()` gives its title the rule it refuses by:**
  `titled("reports_title", canSeeReports)`, or `(session, { id }) => readReport(session, id)`
  for a page about one thing. Next.js puts the title in the tab over the 404 as well, so
  without the rule it tells whoever was refused which page that was. With it they get "Page not
  found", as at an address that leads nowhere. `tests/a9-refused-pages.test.ts` asks every such
  page as every kind of visitor. A `generateMetadata` that is not made by `titled()` asks
  `refuses()`: Next.js gives it the parts of the address decoded, and the page gets them encoded.
- **Whatever is said and not shown is content.** An `aria-label`, a live message or a `sr-only`
  text goes to everyone who gets the page: it follows the same rules as the visible text, and
  tells the management side nothing that the page keeps from it.
- **Buttons that repeat in a list say what they act on**, the visible words first:
  ``aria-label={`${t("resources_edit")}: ${resource.name}`}``. A button that is on or off has
  `aria-pressed`, or is a `ToggleSwitch` (`src/components/toggle-switch.tsx`).
- **Focus.** `FocusKeeper` (root layout) gives the focus back when the control that had it is
  disabled for a moment or taken away. A step or a form that is replaced by its result moves it
  itself, to the new heading (`tabIndex={-1}`). Do not disable a submit button because a field is
  empty: use `required`. Do not disable a select or a menu button while it saves either: its list
  gives the focus back to it as it closes, and finds nothing to give it to.
- **Errors** of a form are shown in the form with `role="alert"`, not in a toast, and a field's
  own is tied to it with `aria-describedby` and `aria-invalid`. A toast is for what went well.
- **Account forms** have their `autoComplete` values and never refuse a paste: a password
  manager has to be able to fill them.
- **Colours.** For small text take the `-text` tokens on the dark grounds, `-ink` on an off-white
  card, `-fill` under off-white text, and `--color-control` for the edge of a field. The plain
  `terracotta`, `sage` and `danger` are for borders and large headings. No text gets an
  `opacity`. A pair that is new goes into the table of the test.
- **`globals.css` outranks Tailwind** for `a`, `label`, the headings and `:focus-visible`: those
  rules are in no layer. A size or colour that must differ is an inline `style` or a class with
  `!`, and a link inside a sentence has the class `underline`.
- **Languages.** Text a person wrote carries `lang` (the row's `language`) and `dir="auto"`;
  `TranslatedText` does it. A building's name or address goes in a `<bdi>`, or the house number
  lands at its end in Arabic and Yiddish. Text that stays English (city records, boroughs) has
  `lang="en"`. Dates are `newYorkDay()` and `newYorkTime()` with the reader's language.
- **Size.** At 320 pixels wide, and in Russian, nothing may scroll sideways but the admin
  navigation: rows are `flex-wrap`. Anything pressed is at least 24 by 24 pixels.
- **Motion** stops for `prefers-reduced-motion` (`globals.css`). What moves for longer than five
  seconds needs a button as well: the landing page has `HeroMotionArea` and `useHeroMotion()`.
- **To look at a page:** the axe-core of `node_modules` can be injected into any page of a
  local server; its `target-size` rule has to be switched on. It does not measure text over a
  gradient or over the skyline: compute those.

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
- **Signing in in the browser:** call `router.refresh()` after navigating. A
  layout is not rendered again on navigation, and the root layout reads the session to
  tell the footer which links the role can use (`footerLinks()` in
  `src/components/app-footer.tsx`), and the other tabs who is signed in.
- **Signing out:** `clearTranslationCacheInEveryTab()`, which tells the other tabs, then
  `leave()`. Every open tab leaves its page when somebody signs out in another one, or signs in
  there to another account, or loads a page there with nobody signed in (`LeaveOnSignOut` in the root layout,
  `src/lib/leave-on-sign-out.ts`): it hides the page and loads `/dashboard` or `/admin` anew,
  which send a visitor with no session on. Never `router.push()` there: the router keeps the
  pages before it for the back button.
  - A page added later is left as well. One that is for anyone is added to `isPublicPage()`, and
    to the list in `tests/a10-signout-tabs.test.ts`; it stays, and its memory of other pages goes.
  - `/messages` leaves by its own rules. It is known by the attribute `data-leaves-by-itself`,
    never by its address: a tab at the 404 that others get there must do what one at any made-up
    address does.
  - A tab whose session merely expired, or was ended from elsewhere, is told nothing until a
    page is loaded in that browser: one drawn for nobody tells the other tabs so.
- **Posts are attributed to units, never to people.** An admin's post shows the role it
  was signed with when it was written ("A role in a record"), and the admin's name before
  it when the account has one.
- **Privacy defaults.** When a choice is open, take the more private one: answer the same
  whether or not an account exists, name nobody in an email to an unverified address, send
  a title and a link rather than the text.
- **Logs.** Prefix with the area in brackets (`[email]`, `[i18n]`, `[cron]`,
  `[notify]`, `[password-reset]`, `[tracking]`, `[vault]`, `[messages]`). Never log a token, a
  password, a reset link, a document's name, anything of a message or, in production, an
  address.
- **Navigation.** The footer of the tenant pages holds four items, which is what fits a
  phone: four take 328 of 375 pixels. A new page is linked from the dashboard's header and,
  for admins, from `adminNavItems()` in `src/components/admin-nav.tsx`, whose row scrolls
  sideways where it does not fit. `buildBreadcrumb()` in `src/components/breadcrumb.tsx`
  names it. Over a 404 the trail names nothing: the not-found page tells it so, in the browser
  (`LeadsNowhere`), so a page has nothing to do for that. Keep `src/app/not-found.tsx` the only
  one, and add no `loading.tsx`: it would be sent, with the trail over it, before the page has
  refused. No test runs `LeadsNowhere`: after a change to it, open a page that refuses you, on
  the production build. A link an admin cannot use is not shown to it:
  `adminNavItems()`, `systemNavItems()` and `footerLinks()` choose by an `Access`
  (`accessOf(session)`: the side and the permissions of the role, and nothing else of the
  session), and each link names the permission that shows it. The browser is told no more than
  that, and decides nothing by it: every page and route asks the session.
- **A page drawn in the browser** (`"use client"` at its top: `/settings`, `/send-report`,
  `/admin/units`, `/admin/sections`, `/admin/moderation`, `/admin/system/signups`,
  `/admin/onboard`) cannot refuse anybody: it would ask a route, be refused, and draw the
  refusal. The `layout.tsx` beside it asks instead, before anything is drawn, and sends on
  whoever the page has nothing for, as a page the server draws does for itself: a visitor
  with no session to `signedOutPath()` or `/admin/login`, an admin who is not a system
  admin away from a system page, a system admin who has entered no building to
  `/admin/system`. `tests/a11-drawn-in-the-browser.test.ts` has the table; a new such page
  gets a row. The admin ones are still drawn before the page knows what its reader's role
  holds: their navigation is drawn for `ACCESS_UNTIL_READ`
  (`src/lib/use-admin-context.ts`) until the page has read what the admin layout wrote. A
  link added later goes into `DRAWN_ONCE_READ` there: it shows once the reader is known to hold
  its permission. A page the server draws passes `access={accessOf(session)}` instead.
- **Dialogs** lie over the site's top and bottom bars. One with more than a few lines needs a
  height that ends inside the screen and scrolls, and `initialFocus` on its title, as the
  rotate dialog on `/admin/units` has: left alone it opens at its first link or button, scrolled
  past what it says.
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
| add a permission, or change which roles hold one | `PERMISSIONS` in `src/lib/permissions.ts`, its string, the table and the recipe under "Roles and permissions" here, and the tables in `tests/b7-permissions.test.ts` and `tests/b7-rules.test.ts` |
| add a kind of row that is a unit's own, or anything that resets a unit's account | its rule, `nextAccountStart()`, the table under "A unit's account, and `since`" here, and `tests/a8-rotation.test.ts` |
| add a rate limit, an input limit or a notification | the matching table here |
| record a new kind of admin action, or change who reads the audit log | the table and the rules under "Audit log" here |
| add a file to `src/lib/`, or a convention later sessions must follow | "Where things are" or "Conventions" here |
| add a page | its title, and a row in the table of `tests/b13-accessibility.test.ts`; if it can answer 404, the rule in its title and a row in `tests/a9-refused-pages.test.ts` |
| change what messages store, show or promise, or who takes part | `docs/messages-threat-model.md`, the `messages_know_…` strings, and "Messages" here |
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
