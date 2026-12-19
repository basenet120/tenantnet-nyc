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

- **Rows:** `createBuilding`, `createUnit`, `createAdmin` and `createSection` in `helpers/factories.ts`.
- **Who is calling:** `signInAsUnit(unit)` and `signInAsAdmin(admin)` in `helpers/session.ts`. They create a real session row, so `getSession()` and the guards run unchanged.
- **Route handlers** are imported and called: `await POST(apiRequest("/api/posts", { body }))`. A route with a parameter takes a second argument, `{ params: Promise.resolve({ id }) }`.
- **Rate limits:** `apiRequest` gives every request a new client address. Pass `ip` to make several requests come from one caller.
- **Pages** are async Server Components, which Vitest cannot render. Test the query or rule a page uses against real rows. A page can still be called as a function to check that it refuses: `redirect()` and `notFound()` throw errors whose `digest` starts with `NEXT_REDIRECT;` and equals `NEXT_HTTP_ERROR_FALLBACK;404`.
- **Outside services:** `ANTHROPIC_API_KEY`, `RESEND_API_KEY` and `BLOB_READ_WRITE_TOKEN` are empty in tests, so translation, email and uploads are skipped the way they are without keys. To test one of those paths, mock the client and set the key with `vi.stubEnv`, as `i18n.test.ts` does.
- Console output is shown only for tests that fail.
