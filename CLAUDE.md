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
- `@vercel/blob` 2 and `sharp` 0.35.5 for photos, `resend` 6.12.3 for email,
  `@anthropic-ai/sdk` 0.91.1 for translation, `bcryptjs` for passwords, `qrcode` for door
  codes.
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
npx prisma db seed           # 1 building, 17 units, 5 sections, 2 admins; needs ADMIN_PASSWORD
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
- `RESEND_API_KEY`, `ANTHROPIC_API_KEY` and `BLOB_READ_WRITE_TOKEN` are optional. Without
  one, the code skips that feature and says so in the log; it never throws. Keep it that
  way: CI and every local setup run without them.
- `NEXT_PUBLIC_SITE_URL` is inlined when the app is built. Build absolute links with
  `getSiteUrl()` (`src/lib/site-url.ts`), never with a hard-coded origin.

## Where things are

```
prisma/schema.prisma      the models; prisma/migrations/ is what builds a database
prisma/seed.ts            first building and admins
src/app/                  pages and route handlers (API under src/app/api/)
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
| `auth.ts` | `getSession()`, `getRegisteringUnit()`, `signedOutPath()`, `sessionBuildingId()`, `createUnitSession()`, `createAdminSession()`, `setSessionCookie()`, `deleteExpiredSessions()` |
| `post-filters.ts` | `postVisibilityWhere()`, `canViewPost()`, `canSeeTenantNames()`: who sees which post |
| `audit-log.ts` | `audited()`: an admin's action and its entry in one transaction; `canReadAuditLog()`, `readAuditLog()`: who is shown what of the log; `auditWording()`, `newYorkTime()` |
| `account-input.ts` | `normalizeEmail()`, `boundedText()`, `passwordProblem()`, `ACCOUNT_LIMITS`, `USERNAME_PATTERN` |
| `passwords.ts` | `hashPassword()`, `passwordMatches()` |
| `password-reset.ts` | `createPasswordResetToken()`, `passwordResetLink()`, `sendPasswordResetLinks()`, `resetPassword()` |
| `notifications.ts` | `notifyNewPost()`, `notifyNewComment()`, `notifyStatusChange()`: who is emailed |
| `email.ts` | the Resend client, `escapeHtml()`, `wrapHtml()`, every template (`sendWelcomeEmail()` and the rest) |
| `after-response.ts` | `afterResponse()`: work done once the response is sent |
| `rate-limit.ts` | `enforceRateLimit()` (per client address), `enforceRateLimitFor()` and `callerKey()` (per account) |
| `uploads.ts` | `blobStoreHost()`, `uploadedImageUrl()`, `checkImageUrls()`: which image addresses are ours |
| `i18n.ts` | `SUPPORTED_LANGS`, `isSupportedLang()`, `translateUiStrings()`, `translateCached()`, `getEnglishContent()` |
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
**admin** is a person with a role.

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
  buildingId }` or `{ type: "admin", adminId, email, role, buildingId, name }`. Expired
  rows are deleted each time anyone signs in.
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
- **Rotating a door code** (`POST /api/admin/units/[id]/rotate`) deletes the unit's
  account: sessions, name, email, username, password, preferences. Its posts and comments
  stay with the unit.

## Roles, and who may see what

| Who | Belongs to | May |
| --- | --- | --- |
| unit | one building | read its building's public posts and its own private ones; post, comment, upload, send reports; read the building's audit log |
| `tenant_rep` | one building | read every post in the building; post, comment and send reports; post bulletins; moderate; manage sections; see and rotate door codes; invite a management rep; see tenant names; read the building's audit log |
| `mgmt_rep` | one building | read the building's **public** posts and comment on them. It cannot post, send reports, moderate, manage sections, see or rotate door codes, or invite anyone, and is never given a tenant's name, which units have registered, a count that includes a private post, or any of the audit log |
| `system_admin` | no building | onboard buildings, review signup requests, and "enter" a building (`POST /api/admin/system/switch-building` stores it on the session), where it can do what a tenant rep can. With no building entered it reads the audit log entries that belong to no building |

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

- `canViewPost(viewer, postId)` asks the same rule about one post. Code with no session
  (the digest, notifications) builds a viewer per recipient:
  `{ type: "admin", role, buildingId }`.
- A post the caller may not see answers **404**, not 403: the caller is not told it exists.
- `canSeeTenantNames(viewer)` decides whether first names and registration status are
  loaded at all.
- Never include a whole unit row (`unit: true`): it carries `passwordHash`, `qrToken`,
  name, email and phone. Select the fields you show: `unit: { select: { label: true } }`.
- A role the rule does not know gets a management rep's view until it is given a rule.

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
written and read only through `src/lib/audit-log.ts`. The tenant side of a building reads
it at `/audit-log`, to check what its admins do with tenants' posts.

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
tenant rep, a system admin, and anyone who may open the post now. Which admin account
acted is stored (`actorId`) and shown to nobody. Times are shown in New York time
(`newYorkTime()`), whatever zone the server keeps.

| Kind | Recorded by |
| --- | --- |
| `post_deleted` | `DELETE /api/admin/posts/[id]`, `PATCH /api/admin/posts/[id]/moderate` (delete) |
| `post_status_changed`, `post_pinned`, `post_unpinned` | `PATCH /api/admin/posts/[id]`, `PATCH /api/admin/posts/[id]/moderate` |
| `comment_deleted` | `DELETE /api/admin/comments/[id]` |
| `role_granted` | `POST /api/admin/invite-mgmt` (a management rep), `POST /api/admin/system/onboard` (the new building's tenant rep) |
| `unit_qr_rotated` | `POST /api/admin/units/[id]/rotate` |
| `section_created`, `section_renamed`, `section_updated` | `POST /api/admin/sections`, `PUT /api/admin/sections` |
| `building_entered`, `building_left` | `POST /api/admin/system/switch-building`, in the log of the building entered or left |
| `signup_status_changed` | `PATCH /api/admin/system/signups`, in no building |

Not recorded: a bulletin (the post is its own record, under the admin's role), an admin's
own notification settings and password, what a unit does with its own account, and the
accounts the seed creates. Signing out, or a session that expires, inside a building
leaves no `building_left`.

A route that records is tested for three things, with `tests/helpers/audit-log.ts`: the
action leaves exactly the entries it should, a refused attempt leaves none, and the action
is undone when its entry cannot be written. `tests/README.md` says how.

## Input rules the routes share

- Parse with `await request.json().catch(() => null)` and check the type of every field:
  bad input is a 400, never a 500. (Some older admin routes do not do this yet.)
- Lengths: `CONTENT_LIMITS` (title 200, post 10,000, comment 5,000) and `ACCOUNT_LIMITS`
  (name 100, phone 30, email 320). They are enforced in the routes, not in the schema.
- Posts, comments and bulletins refuse text containing a NUL character with 400: Postgres
  cannot store it.
- An address someone typed is checked with `EMAIL_PATTERN` (one address, nothing that
  could add a second recipient or a display name).
- `language` must pass `isSupportedLang()`; `visibility` must be `public` or `private`.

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
| `/api/comments` | 60 per hour | account |
| `/api/upload` | 30 per 10 minutes | account |
| `/api/translate` | 300 per 5 minutes | account |
| `/api/send-report` | 10 per hour | account |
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

## Email and notifications

- Everything is sent through Resend. The templates are in `src/lib/email.ts` and go through
  one `deliver()`: one recipient per message, several messages in one batch call. It never
  throws and returns how many emails Resend accepted. Resend reports a refusal by
  returning `{ error }`, not by throwing: check it wherever the client is called directly.
- `src/lib/notifications.ts` decides who is told. Three rules hold for every notification:
  each recipient is put to `canViewPost()`; nobody is emailed about their own action; an
  email carries a title and a link, never the text of a post or comment. Units are named
  by label and admins by role.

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
- Without `RESEND_API_KEY`, `npm run dev` logs `[email] would send …` for each email that
  goes through `deliver()`. Reports (`/api/send-report`) and password reset emails use the
  client directly and log only that they were skipped.
- All emails are in English.

## Translation

Six languages (`SUPPORTED_LANGS` in `src/lib/i18n.ts`): English, Spanish, Chinese,
Russian, and right-to-left Yiddish and Arabic. The viewer's language is the `tn_lang`
cookie (`getLang()`), set by `POST /api/set-language`.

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
- **Posts and comments** are stored as written, with an English version in `titleEn` and
  `bodyEn` when the author's language is not English (`getEnglishContent()`, called when
  the post is created). Pages render them through `TranslatedText`, which asks
  `POST /api/translate` for `{ toLang, sourceType, sourceId }`. The route reads the text
  from the database through the visibility rule; it never translates text from the
  request. Results are cached in `translations` and in the tab's `sessionStorage` under
  `tn_t_…` keys, which signing out clears in every open tab. They are translations of
  what the viewer could read, private posts included, so they are never kept in
  `localStorage`.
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
- `ANTHROPIC_API_KEY`, `RESEND_API_KEY` and `BLOB_READ_WRITE_TOKEN` are forced empty.
  Nothing may leave the machine.
- **A new route or page that takes an id, or reads or writes inside a building, is asked
  about another building's rows.** A phase does that in its own file,
  `tests/<phase>-cross-building.test.ts`, with the two buildings and the checks in
  `tests/helpers/cross-building.ts`; `tests/cross-building.test.ts` covers what existed
  before Part B. What each role sees inside its own building is in
  `tests/post-visibility.test.ts`.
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
- **Posts are attributed to units, never to people.** An admin's post shows the role.
- **Privacy defaults.** When a choice is open, take the more private one: answer the same
  whether or not an account exists, name nobody in an email to an unverified address, send
  a title and a link rather than the text.
- **Logs.** Prefix with the area in brackets (`[email]`, `[i18n]`, `[cron]`,
  `[notify]`, `[password-reset]`). Never log a token, a password, a reset link or, in production, an
  address.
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
