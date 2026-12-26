# Tests

```bash
npm test                              # everything, once
npx vitest                            # watch mode
npx vitest run tests/auth.test.ts     # one file
```

## Database

The tests need Postgres running on this machine. They use a database of their own, never the app's:

- `TEST_DATABASE_URL` if it is set. Otherwise `DATABASE_URL`, from the environment or `.env`, with `_test` added to the database name.
- The host must be `localhost` and the name must end in `_test`. Anything else is refused before a connection is made.

Each run drops that database, rebuilds it from `prisma/migrations`, and fails if `prisma/schema.prisma` describes anything the migrations do not build. Every test then starts signed out, with every table empty.

## Writing a test

Tests are `tests/*.test.ts` and import `describe`, `it` and `expect` from `vitest`.

- **Rows:** `createBuilding`, `createUnit`, `createAdmin`, `createSection`, `createPost` and `createComment` in `helpers/factories.ts`. `createReport` and `createReportThread` in `helpers/reports.ts`. `createVaultDocument` in `helpers/vault.ts`. `createSkillListing(unit, overrides)` (pass `ownerSince` for an entry a household before left behind) and `createLocalResource(buildingId, overrides)` in `helpers/mutual-aid.ts`. Messages are never made as rows: see below.
- **Admins and their roles:** `createAdmin(role, buildingId)` makes an account with one of the three built-in roles: a tenant rep or a management rep of `buildingId`, or a system admin, which belongs to no building (`null`). It returns the account with `role` and `buildingId` beside it. `createRole({ name, side, permissions })` makes a role as a system admin would define one (the tenant side and everything a role there may hold, unless told otherwise), `createAdminWithRole(role, buildingId)` an account that has it, and `giveRole(admin, buildingId, role)` gives an account a role in one more building. A role, a building and the email settings are no longer on the admin's row: a test that reads them asks `adminAsBefore(id)` or `adminsAsBefore(where)` in `helpers/admins.ts`, or the `admin_memberships` row itself.
- **Who is calling:** `signInAsUnit(unit)` and `signInAsAdmin(admin)` in `helpers/session.ts`. They create a real session row, so `getSession()` and the guards run unchanged. An admin is signed in to the building of the row a factory returned: `signInAsAdmin(await giveRole(admin, other.id, "mgmt_rep"))` for an account with a role in a second building, `signInAsAdmin(systemAdmin, building.id)` for a system admin who has entered one.
- **A session's row** keeps the SHA-256 of its token, never the token: a test that looks a row up by the token `signInAsUnit` or `signInAsAdmin` returned asks for `{ tokenHash: sessionTokenHash(token) }` (`@/lib/auth`).
- **An admin as a viewer, built by hand,** is the side of its role and what the role holds, never a role's name: `adminViewer("tenant_rep", buildingId)` in `helpers/viewers.ts` for one of the three built-in roles, `viewerFor(role, buildingId)` from `@/lib/permissions` for any other, and `accessFor("mgmt_rep")` for what the navigation and the footer are told.
- **A unit as a viewer, built by hand** (what the notifications do for each recipient) says since when the unit has had its door code: `{ type: "unit", unitId: unit.id, buildingId, since: unit.qrTokenCreatedAt }`, from the row `createUnit` returned. The compiler refuses one without it. What is a unit's own (its posts below the building level, the posts that name it, its reports, its vault) is shown to it from that date on, so a test that backdates such a row backdates the unit's door code as well: `prisma.unit.update({ data: { qrTokenCreatedAt } })`.
- **A rotated door code:** go through the real route as the tenant rep, then register the unit again through `POST /api/register`, as `a8-rotation.test.ts` does (`rotateDoorCode`, `moveIn`). That file has, as one table, what each viewer may open before a rotation and after it. A new kind of content that is a unit's own is added to it.
- **Route handlers** are imported and called: `await POST(apiRequest("/api/posts", { body }))`. A route with a parameter takes a second argument, `{ params: Promise.resolve({ id }) }`.
- **Rate limits:** `apiRequest` gives every request a new client address. Pass `ip` to make several requests come from one caller.
- **Pages** are async Server Components, which Vitest cannot render, but it can call them. A page that refuses throws: match it with `NOT_FOUND` or `redirectTo(path)` from `helpers/page.ts`. A page that answers returns its elements: `pageText(element)` is every string it was about to show, `elementsNamed(element, "PostCard")` the props of one kind of element, and `rowsReadBy(() => Page())` every row it read from the database, shown or not (`postRowsReadBy` for posts, comments and units only).
- **What a request changed:** `everyRow()` before and after, then `rowsChanged(before, after)`, both in `helpers/database.ts`. A request that must be refused leaves `[]`: not one row added, removed or changed in any table.
- **The audit log:** a route in which an admin changes or removes something records it ("Audit log" in `CLAUDE.md`), and is tested for three things with `helpers/audit-log.ts`. After the request, `auditEntries()` equals exactly the entries expected, each built with `auditEntry({ kind, buildingId, actorRole, actorId, ... })`: one for each thing that changed, none for a request that changed nothing. A refused attempt leaves `rowsChanged` empty, which covers the log too. And between `refuseAuditEntries()` in `beforeEach` and `acceptAuditEntries()` in `afterEach`, the route throws and changes nothing: the action and its entry are one transaction. `audit-log.test.ts` does all three for every route that records, as tables. A new kind of entry about a post or a unit also needs a test of what each reader of the log is given: `readAuditLog(session)` for the author's unit, another unit and the tenant rep.
- **Accessibility:** `b13-accessibility.test.ts` draws pages inside the layouts around them and reads the HTML for names, labels, headings and languages, and `globals.css` for contrast. A new page is one row in its table.
- **A page that refuses somebody with a 404:** `a9-refused-pages.test.ts` asks every one as every kind of visitor, and compares the title and the breadcrumb with those of an address that leads nowhere. A new one is one row in its table, with who is refused.
- **Interface strings:** nothing to write. `interface-strings.test.ts` reads every file under `src/i18n/` itself, whatever a phase has put in its own: a key in two files of a set (or twice in one), a file that `src/i18n/strings.ts` does not list, and a value that is not text each fail it.
- **Work after the response:** `after()` from `next/server` only works inside a real request. A route that hands it work through `afterResponse()` (`src/lib/after-response.ts`) does that work before it returns when a test calls the handler, so such a test needs nothing more. A route that calls `after()` itself, or a test about what happens before and after the response goes out, replaces `after()` with the queue in `helpers/after-response.ts`: its header comment has the `vi.mock("next/server", ...)` to copy. The work then waits for `runAfterResponse()`, `afterResponseTasks()` says how much is waiting, and `beforeEach(forgetAfterResponse)` empties the queue. `account-emails.test.ts` and `password-reset.test.ts` show it.
- **Passwords:** bcryptjs takes about a quarter of a second per password at the app's cost. A test file whose routes hash or check passwords calls `cheapPasswordHashing()` from `helpers/accounts.ts` at its top: the same passwords are hashed and compared, at the cheapest cost. `passwordHashFor(password)` makes a hash to store on a unit or an admin the test creates, and `passwordChecks()` counts the comparisons since the test began. Do not give a helper a name that starts with `use`: eslint reads it as a React hook.
- **The network:** nothing may leave the machine. A route that calls `fetch` (the NYC Open Data lookups) is tested with `vi.spyOn(globalThis, "fetch")`.
- **Outside services:** `ANTHROPIC_API_KEY`, `RESEND_API_KEY`, `BLOB_READ_WRITE_TOKEN` and `VAULT_READ_WRITE_TOKEN` are empty in tests, so translation, email, uploads and the vault are skipped the way they are without keys. To test one of those paths, mock the client and set the key with `vi.stubEnv`, as `i18n.test.ts` does. The vault is tested against the fake store in `helpers/vault.ts`: its header has the two `vi.mock` calls and the `beforeEach` to copy, and both Blob modules have to be mocked in any file that imports a vault route or the vault page.
- **Messages** are written and read by the browser's own code (`src/lib/message-client.ts`) against the real route. `browserOfUnit(await createHousehold(building.id))` and `browserOfAdmin(await createRep(building.id))` in `helpers/messages.ts` are each a browser with a session, a storage and a clock of its own, in which messages are turned on: `await a.send(b.account(), "text")`, `await reads(b, a)`, `await refusalOf(a.send(...))`. `raw({ action, ... })` is a request made by hand with that browser's secret, `wire.lies` and `wire.meddle` stand between it and the site and change what it is told, and `pageOfUnit(unit, { store: a.store })` opens the page once more in the browser of `a`. A file that uses the helper calls `cheapPasswordHashing()` at its top. All browsers share one jar of cookies, so two of them ask one after the other, never with `Promise.all`.
- **Two things at once:** `inTheMiddleOf(first, other, then)` in the same helper holds a transaction open after `first`, starts `other`, waits until the database says that it is waiting, does `then` and lets both end. That is the order a race needs to go wrong in, every time, and not once in a hundred runs.
- **Email:** a test file that sends email replaces the Resend client with two mocks (the header comment of `helpers/outbox.ts` has the `vi.mock("resend", ...)` to copy) and loads the routes after setting `RESEND_API_KEY`, as `notifications.test.ts` does. `acceptEmail(send, sendBatch)` in `beforeEach` makes the client accept everything, `sentEmails(send, sendBatch)` is every email it was handed, alone or in a batch, and `linksIn(html)` the addresses an email links to. Resend does not throw when it refuses: a mocked `send` resolves to `ACCEPTED`, `BATCH_ACCEPTED` or `REFUSED`, never to `undefined`.
- **A data migration** is tested on rows of the shape it was written for. `scratchDatabaseBefore(migrationName)` in `helpers/scratch-database.ts` builds a second database, whose name also ends in `_test`, from the migrations that come before that one. It returns `db` (raw SQL only: the tables are older than the Prisma schema), `migrate()` to run the migration as the migration tool does, and `drop()` for `afterEach`. `email-migration.test.ts` shows it.
- **What a Client Component does in the browser** cannot be run here: there is no DOM. Put the decision in a function the test can call, as `footerLinks()` in `src/components/app-footer.tsx`, `adminNavItems()` and `buildBreadcrumb()` are, and check the rest by hand in a browser.
- **A change someone else has to make:** `it.fails(...)` passes while its body fails, and fails once the body passes. Use it to leave a test for a file you may not edit; whoever makes the change removes `.fails`.
- Console output is shown only for tests that fail.

## A new route or page

Anything that takes an id, or reads or writes inside a building, is asked about another building's rows. `helpers/cross-building.ts` has the two buildings (`twoBuildings()`): a unit, a tenant rep, a management rep and a system admin who has entered the first one (`CALLERS`) each ask about the second. `cross-building.test.ts` does this for everything that existed before Part B. A phase does it for its own routes and pages in a file of its own, `<phase>-cross-building.test.ts`, so that phases worked on at the same time do not edit the same file. The header of the helper has the lines to start from:

- A request goes into the file's own `ATTEMPTS`, with the status each caller should get (`BY_ADMINS`, `BY_POSTERS`, `BY_ANYONE`, or a map of its own). `expectOutOfReach(f, caller, attempt)` checks the rest: that status, nothing of the other building in the answer, and no row changed in any table, the work a route left for after the response included.
- A page goes through `expectNothingOfOther(f, page)`: nothing of the other building among the rows it read, or in what it was about to show. It returns the page's text, to check that the caller's own building is there.
- Every text in the other building contains the word "Otherside" (`MARK`), which is how a leak is recognized. A phase that adds a table creates a row of it in the other building on top of the fixture, with `MARK` in its texts, and pushes its id onto `f.other.ids`.
- `vi.mock` is per file. The helper's header says which mocks a file needs: the `after()` queue for a route that defers work, the Resend client only where a key is set, and a `fetch` spy for a route that calls out.

A system admin who has entered no building is given nothing of any building: no unit, no door code, no post. `a11-no-building.test.ts` asks the routes and pages that read them; a new one that reads tenants' content or a unit is asked there, signed in with `signInAsAdmin(systemAdmin)` and no building. A page drawn in the browser (`"use client"`) gets a row in `a11-drawn-in-the-browser.test.ts`, with where its layout sends each kind of visitor, and an older admin route's new field a line in `a11-bad-input.test.ts`.

What each kind of viewer may see inside their own building is in `post-visibility.test.ts`
(tenant names, and the two levels that existed first), `b5-visibility.test.ts` (every
viewer against every level of a post, as one table), `b6-tenant-only.test.ts` (what a
management rep is given of a tenant-only section) and `a8-rotation.test.ts` (what a unit
is shown before and after its door code is rotated). Those ask as the three built-in
roles. `b7-rules.test.ts` asks as roles a system admin could define: what each permission
opens and nothing else, as one table, what a role with no permission is shown on each side,
and that a role on the management side is shown what a management rep is, whatever it
carries. A new permission, and a new page or route that asks for one, is added there.

## Roles

`b7-permissions.test.ts` holds the list of permissions written out by hand, on the side each
may be held on: a permission added to `src/lib/permissions.ts` fails it until it is added
there too, on purpose. It also reads every file under `src/`, `prisma/` and `scripts/` and
fails when one outside `src/lib/permissions.ts` names a built-in role in quotes: a rule or
a route asks `can(session, "<permission>")`. `b7-define.test.ts`, `b7-assign.test.ts` and
`b7-buildings.test.ts` are the routes that define roles, give them, and take an account
from one of its buildings to another; `b7-notifications.test.ts` is what an account with
roles in two buildings is emailed for each; `b7-migration.test.ts` is the migration, on
rows of the shape it was written for.

`b7-unchanged.test.ts` is of another kind: it asks every page and every route as each kind
of visitor (nobody, two units, a tenant rep, a management rep, and a system admin inside
the building, outside every building and inside another one), and compares each answer,
every row a request changed and every email it sent with a record written on the code as
it was before phase B7 (`tests/b7-unchanged/`). It does not run with the others:

```bash
B7_WALK=check npx vitest run tests/b7-unchanged.test.ts
```

Run it after a change to who may see or do what. When it fails it writes what it got next
to the kept record, as `<visitor>.now.txt`. `B7_WALK=record` replaces the records: only
after a page or a route was changed on purpose, and after reading the difference.

## Seeing a test fail

A test that passes the first time has not shown that it can fail. Break the rule it guards (delete the check in the route), run the file, and watch it fail before restoring the route. Every rule behind `cross-building.test.ts` was broken this way once.

## CI

`.github/workflows/ci.yml` runs `npm run lint`, `npm run typecheck`, `npm test` and `npm run build` on every pull request and on pushes to `main` and `integration`, on Node 26 with a Postgres 17 service. It uses no secrets. `DATABASE_URL` there is `postgresql://postgres@localhost:5432/tenantnet`, so the tests run in `tenantnet_test`, built from the migrations exactly as on a laptop: a migration that does not apply to an empty database, or a schema change without a migration, fails the run.

Lint fails the run on warnings as well as errors: `npm run lint` is `eslint --max-warnings 0`.
