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

- **Rows:** `createBuilding`, `createUnit`, `createAdmin`, `createSection`, `createPost` and `createComment` in `helpers/factories.ts`.
- **Who is calling:** `signInAsUnit(unit)` and `signInAsAdmin(admin)` in `helpers/session.ts`. They create a real session row, so `getSession()` and the guards run unchanged.
- **Route handlers** are imported and called: `await POST(apiRequest("/api/posts", { body }))`. A route with a parameter takes a second argument, `{ params: Promise.resolve({ id }) }`.
- **Rate limits:** `apiRequest` gives every request a new client address. Pass `ip` to make several requests come from one caller.
- **Pages** are async Server Components, which Vitest cannot render, but it can call them. A page that refuses throws: match it with `NOT_FOUND` or `redirectTo(path)` from `helpers/page.ts`. A page that answers returns its elements: `pageText(element)` is every string it was about to show, `elementsNamed(element, "PostCard")` the props of one kind of element, and `rowsReadBy(() => Page())` every row it read from the database, shown or not (`postRowsReadBy` for posts, comments and units only).
- **What a request changed:** `everyRow()` before and after, then `rowsChanged(before, after)`, both in `helpers/database.ts`. A request that must be refused leaves `[]`: not one row added, removed or changed in any table.
- **The audit log:** a route in which an admin changes or removes something records it ("Audit log" in `CLAUDE.md`), and is tested for three things with `helpers/audit-log.ts`. After the request, `auditEntries()` equals exactly the entries expected, each built with `auditEntry({ kind, buildingId, actorRole, actorId, ... })`: one for each thing that changed, none for a request that changed nothing. A refused attempt leaves `rowsChanged` empty, which covers the log too. And between `refuseAuditEntries()` in `beforeEach` and `acceptAuditEntries()` in `afterEach`, the route throws and changes nothing: the action and its entry are one transaction. `audit-log.test.ts` does all three for every route that records, as tables. A new kind of entry about a post or a unit also needs a test of what each reader of the log is given: `readAuditLog(session)` for the author's unit, another unit and the tenant rep.
- **Work after the response:** `after()` from `next/server` only works inside a real request. A route that hands it work through `afterResponse()` (`src/lib/after-response.ts`) does that work before it returns when a test calls the handler, so such a test needs nothing more. A route that calls `after()` itself, or a test about what happens before and after the response goes out, replaces `after()` with the queue in `helpers/after-response.ts`: its header comment has the `vi.mock("next/server", ...)` to copy. The work then waits for `runAfterResponse()`, `afterResponseTasks()` says how much is waiting, and `beforeEach(forgetAfterResponse)` empties the queue. `account-emails.test.ts` and `password-reset.test.ts` show it.
- **Passwords:** bcryptjs takes about a quarter of a second per password at the app's cost. A test file whose routes hash or check passwords calls `cheapPasswordHashing()` from `helpers/accounts.ts` at its top: the same passwords are hashed and compared, at the cheapest cost. `passwordHashFor(password)` makes a hash to store on a unit or an admin the test creates, and `passwordChecks()` counts the comparisons since the test began. Do not give a helper a name that starts with `use`: eslint reads it as a React hook.
- **The network:** nothing may leave the machine. A route that calls `fetch` (the NYC Open Data lookups) is tested with `vi.spyOn(globalThis, "fetch")`.
- **Outside services:** `ANTHROPIC_API_KEY`, `RESEND_API_KEY` and `BLOB_READ_WRITE_TOKEN` are empty in tests, so translation, email and uploads are skipped the way they are without keys. To test one of those paths, mock the client and set the key with `vi.stubEnv`, as `i18n.test.ts` does.
- **Email:** a test file that sends email replaces the Resend client with two mocks (the header comment of `helpers/outbox.ts` has the `vi.mock("resend", ...)` to copy) and loads the routes after setting `RESEND_API_KEY`, as `notifications.test.ts` does. `acceptEmail(send, sendBatch)` in `beforeEach` makes the client accept everything, `sentEmails(send, sendBatch)` is every email it was handed, alone or in a batch, and `linksIn(html)` the addresses an email links to. Resend does not throw when it refuses: a mocked `send` resolves to `ACCEPTED`, `BATCH_ACCEPTED` or `REFUSED`, never to `undefined`.
- **A data migration** is tested on rows of the shape it was written for. `scratchDatabaseBefore(migrationName)` in `helpers/scratch-database.ts` builds a second database, whose name also ends in `_test`, from the migrations that come before that one. It returns `db` (raw SQL only: the tables are older than the Prisma schema), `migrate()` to run the migration as the migration tool does, and `drop()` for `afterEach`. `email-migration.test.ts` shows it.
- **What a Client Component does in the browser** cannot be run here: there is no DOM. Put the decision in a function the test can call, as `footerLinks()` in `src/components/app-footer.tsx` is, and check the rest by hand in a browser.
- Console output is shown only for tests that fail.

## A new route or page

Anything that takes an id, or reads or writes inside a building, gets a line in `cross-building.test.ts`. That file has two buildings; a unit, a tenant rep, a management rep and a system admin who has entered the first one each ask about the second. Add the request to `ATTEMPTS` with the status each of them should get, and the file checks the rest: nothing of the other building in the answer, and no row changed anywhere. Every text in the other building contains the word "Otherside", which is how a leak is recognized.

What each kind of viewer may see inside their own building (private posts, tenant names) is in `post-visibility.test.ts`.

## Seeing a test fail

A test that passes the first time has not shown that it can fail. Break the rule it guards (delete the check in the route), run the file, and watch it fail before restoring the route. Every rule behind `cross-building.test.ts` was broken this way once.

## CI

`.github/workflows/ci.yml` runs `npm run lint`, `npm run typecheck`, `npm test` and `npm run build` on every pull request and on pushes to `main` and `integration`, on Node 26 with a Postgres 17 service. It uses no secrets. `DATABASE_URL` there is `postgresql://postgres@localhost:5432/tenantnet`, so the tests run in `tenantnet_test`, built from the migrations exactly as on a laptop: a migration that does not apply to an empty database, or a schema change without a migration, fails the run.

Lint fails the run on warnings as well as errors: `npm run lint` is `eslint --max-warnings 0`.
