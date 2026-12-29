# TENANTNET.NYC

A private forum and issue tracker for the tenants of an apartment building. It was built for
449 West 125th Street, a 17-unit rent-stabilized building in Harlem, and can host more
buildings side by side.

- A tenant scans the QR code on their apartment door, registers once, and from then on signs
  in with a username or email and a password, or by scanning the code again.
- Posts are attributed to units ("Unit 3B"), not to people. A post is for the whole
  building, for the tenant rep only, for the units its author chooses, or a draft that only
  its author sees. Management reads the posts for the whole building and nothing else.
- A section can be tenant-only: management is then shown neither the section nor anything
  in it.
- Sections can track issues: reported, acknowledged, fixed, unresolved.
- Tenants and the tenant rep can email a report to management or a city agency under the
  building's name. Each report is kept with a status (sent, opened, replied, resolved,
  unresolved), and the recipient's copy is tracked: the sender and the tenant rep see when
  it was opened.
- Tenants keep documents in a vault: a unit's own, which only that unit's account is shown,
  and the building's, each for the audience the tenant rep chooses.
- When a household leaves, the tenant rep replaces the unit's door code. The household
  that registers next starts with a clean account: it sees what the whole building sees,
  and nothing the last one kept to itself.
- The interface, posts and comments are translated into Spanish, Chinese, Russian, Yiddish,
  Arabic, French, Haitian Creole, Bengali and Korean.
- Three kinds of admin are built in: a tenant rep runs a building, a management rep reads
  the posts that are for the whole building, and a system admin sets up buildings. A system
  admin can define further roles, each a set of permissions on the tenant side or on the
  management side of a building, and a tenant rep gives them to admin accounts. A role on
  the management side can never be given anything tenants keep from management.
- One admin account can have a role in several buildings, and works in one at a time.
- What an admin does (deleting a post, changing a status, rotating a door code and so on)
  is recorded in a log that the building's tenants can read and nobody can change.
- Two tenants, or a tenant and the tenant rep, can write to each other in private. The
  browser locks each message before it leaves, and the server stores only what it cannot
  read. It is still a web page: whoever controls the site could change it so that it reads
  messages, so an app made for private messages protects better.
  [docs/messages-threat-model.md](docs/messages-threat-model.md) says who can and cannot do
  what.

Next.js 16, React 19, Prisma 7 on PostgreSQL, Tailwind CSS 4, deployed on Vercel.

Other documents:

- [CLAUDE.md](CLAUDE.md): how the code is organized, and the rules it follows. Start here
  before changing anything.
- [tests/README.md](tests/README.md): how the tests work and how to write one.
- [docs/messages-threat-model.md](docs/messages-threat-model.md): private messages, what
  protects them and what does not, and the protocol.
- [BLOCKERS.md](BLOCKERS.md): what has to be done by hand before the next deploy.
- [ROADMAP.md](ROADMAP.md): features under consideration.

## Set up on your own machine

### What you need

- **Node.js 26.** It is what CI runs. Next.js 16.4 itself needs 20.9 or newer.
- **PostgreSQL 17**, running on this machine. The tests need a local server in any case:
  they refuse every other host.
- Nothing else. Email, translation, photo uploads and the document vault are switched off
  until their keys are set, and the tests never use them.

### Steps

```bash
npm ci
```

Installs the dependencies and generates the Prisma client into `src/generated/prisma`.
npm lists a few packages whose install scripts it did not run; nothing here needs them.

```bash
createdb tenantnet
```

Creates the database. Any name works; `tenantnet` is the one in `.env.example`.

```bash
cp .env.example .env
```

Then edit `.env`:

- `DATABASE_URL`: your Postgres user, password and database. With a local server that
  trusts local connections, `postgresql://<your user>@localhost:5432/tenantnet`.
- `ADMIN_PASSWORD`: choose one. The seed stops without it.
- Leave the rest as it is to start with.

Use one file, `.env`. Next.js also reads `.env.local` and lets it win, but the Prisma CLI,
the seed and the tests read `.env` only, so with both files the app and the migrations can
end up on two different databases.

```bash
npx prisma migrate deploy
```

Applies every migration in `prisma/migrations` to the database.

```bash
npx prisma migrate status
```

Names the database it looked at and says whether it is up to date. Read the database name
and host it prints before running anything else against it.

```bash
npx prisma db seed
```

Creates one building (449 West 125th Street) with 17 units and 6 sections (the sixth, Mutual Aid, only when the seed creates the building), and two admins:
a system admin with the address in `ADMIN_EMAIL`, and a tenant rep, `rep@tenantnet.nyc`.
Both get `ADMIN_PASSWORD`. It can be run again: it adds what is missing and leaves
existing passwords alone.

```bash
npm run dev
```

Serves the site at <http://localhost:3000>. Another port: `npm run dev -- --port 3001`,
and set `NEXT_PUBLIC_SITE_URL` to match.

### Signing in locally

- **As an admin:** <http://localhost:3000/admin/login>, with either seeded address and
  `ADMIN_PASSWORD`.
- **As a tenant:** a door sticker encodes the address `/auth/<code>`, where the code is the
  unit's `qr_token`. Read one from the database and open it:

  ```bash
  psql tenantnet -c "SELECT label, qr_token FROM units ORDER BY label"
  ```

  then <http://localhost:3000/auth/your-code-here>. The first visit goes to registration.
  The tenant rep's **Units** page draws the same address as a QR code.

Without `RESEND_API_KEY`, `npm run dev` prints a line starting `[email] would send` for
each notification, invite or welcome email, with its recipient, subject and links. Password
reset emails are the exception: without the key no link is created at all.

### Checks

```bash
npm run lint         # eslint
npm run typecheck    # tsc --noEmit
npm test             # vitest, once
npm run build        # prisma generate, then next build
```

CI (`.github/workflows/ci.yml`) runs these four, in this order, on every pull request and on
pushes to `main` and `integration`. Lint fails on warnings as well as errors.

`npm test` needs Postgres running. It drops and rebuilds a database of its own, named after
yours with `_test` added, and never touches the one in `DATABASE_URL`. See
[tests/README.md](tests/README.md).

```bash
npm start
```

Serves what `npm run build` produced, on port 3000.

### Changing the database schema

Edit `prisma/schema.prisma`, then:

```bash
npx prisma migrate dev --name <what_changed>
```

This writes a migration into `prisma/migrations` and applies it to your database. It does
not regenerate the client: run `npx prisma generate` next. Commit the migration with the
code that needs it. `npm test` fails if the schema and the migrations disagree.
`npx prisma studio` opens a browser on the data.

## Environment variables

`.env.example` lists them with placeholders.

| Variable | Needed | What it does | Without it |
| --- | --- | --- | --- |
| `DATABASE_URL` | Always | The Postgres database of the app, the Prisma CLI, the seed and `scripts/prewarm-translations.ts`. | Nothing works. |
| `ADMIN_PASSWORD` | For the seed | Password of the two admins the seed creates. | `npx prisma db seed` stops with a message. Nothing else reads it. |
| `ADMIN_EMAIL` | No | Address of the seeded system admin. | The seed uses `admin@tenantnet.nyc`. |
| `NEXT_PUBLIC_SITE_URL` | No | The site's origin, such as `https://tenantnet.nyc`. Links in emails and link previews are built on it. Its value is fixed when the app is built. | The project's production domain on Vercel; anywhere else `https://tenantnet.nyc`. |
| `RESEND_API_KEY` | For email | Sends notifications, the weekly digest, reports to management, welcome and invite emails, and password reset links, through [Resend](https://resend.com). | Nothing is sent. A report to management answers 503. The forgot-password page still says "check your email", because it never says whether an address has an account. |
| `ANTHROPIC_API_KEY` | For translation | Translates the interface, posts and comments with Claude. | The interface stays in English. Posts and comments are shown as written, and one written in another language is stored without an English version. |
| `BLOB_READ_WRITE_TOKEN` | For photos | Read-write token of a public [Vercel Blob](https://vercel.com/docs/vercel-blob) store. Photos are uploaded with it, and it decides which image addresses a post or comment may carry: only files under `uploads/` in that store. | Uploads fail, posts and comments with images are refused, and stored images are not shown. Text is unaffected. |
| `VAULT_READ_WRITE_TOKEN` | For the document vault | Read-write token of a **private** Vercel Blob store, separate from the photo store. A token for the same store as `BLOB_READ_WRITE_TOKEN` is refused: that store is public. | `/vault` says the vault is not set up yet and offers no upload; the vault's routes answer 503. Nothing else changes. |
| `CRON_SECRET` | For the weekly digest | `GET /api/cron/weekly-digest` runs only for `Authorization: Bearer <CRON_SECRET>`, which Vercel sends with the `weekly-digest` schedule. | Every call is refused with 401, so no digest is sent. Private messages older than 30 days, which the same job deletes, are shown to nobody but stay in the database until somebody next sends or deletes one. |
| `TEST_DATABASE_URL` | No | The database the tests rebuild. Must be on localhost with a name ending in `_test`. | `DATABASE_URL` with `_test` added to the database name. |

Set by the platform, not by you:

| Variable | Set by | Used for |
| --- | --- | --- |
| `NODE_ENV` | Next.js | Cookies are marked `Secure` in production. The `[email] would send` lines appear in development only. |
| `VERCEL_PROJECT_PRODUCTION_URL` | Vercel | The site's origin when `NEXT_PUBLIC_SITE_URL` is not set. |
| `NEXT_TELEMETRY_DISABLED` | The CI workflow | Keeps the build in CI from reporting usage to Next.js. |

## Deploying

The site runs on Vercel. Read [BLOCKERS.md](BLOCKERS.md) before a deploy: it lists what is
waiting to be done by hand right now (migrations not yet applied, variables not yet set,
things to check afterwards). This section describes what the code needs in general.

### What the code needs

| Piece | Why | Notes |
| --- | --- | --- |
| A Vercel project on this repository | Builds with `npm run build` and serves the app. | Node.js 22 or newer; CI uses 26. `main` is the production branch. |
| A PostgreSQL database | Everything is stored there, sessions and cached translations included. | `DATABASE_URL`. The build itself does not connect to it. |
| A public Vercel Blob store | Tenants' photos. | `BLOB_READ_WRITE_TOKEN`. The code uploads with `access: "public"` and works the store's address out from the token, so the variable has to be present. |
| A private Vercel Blob store | The document vault. | `VAULT_READ_WRITE_TOKEN`. A second store, not the photo store: the code refuses a token for the same store. Files are read back through `GET /api/vault/[id]` only. |
| A Resend account with the domain `tenantnet.nyc` verified | All email. | `RESEND_API_KEY`. Notifications are sent from `notifications@tenantnet.nyc` and reports from each building's own `…rep@tenantnet.nyc` address; both are written into the code (`src/lib/email.ts`, `src/lib/building-email.ts`). Keep open tracking and click tracking off for the domain: the app tracks the recipient's copy of a report itself, and Resend's tracking would also reach password reset links and the tenants' copies. |
| An Anthropic API key | Translation. | `ANTHROPIC_API_KEY`. The app uses `claude-haiku-5-5`; the prewarm script uses `claude-sonnet-5-5`. |
| The schedule in `vercel.json` | The weekly digest, and deleting private messages that are too old: Mondays 9:00, New York time. | Needs `CRON_SECRET`. Vercel reads the secret when a deployment goes live, so redeploy after setting it. |

Each of the last five can be left out. The table under "Environment variables" says what
stops working.

### Order of a deploy

1. **Set the variables** for the Production environment in Vercel. `NEXT_PUBLIC_SITE_URL`
   is read during the build, the others when a deployment goes live: redeploy after
   changing any of them.
2. **Apply new migrations to the production database before the code that needs them goes
   live.** With the production `DATABASE_URL` in your own shell:

   ```bash
   npx prisma migrate status
   npx prisma migrate deploy
   ```

   `migrate status` names the database and lists what is not yet applied. Nothing applies
   migrations automatically: the build does not, and no session that works on this
   repository does. [BLOCKERS.md](BLOCKERS.md) lists the migrations that are waiting and
   anything to check before each one.
3. **Deploy** by merging to `main`.
4. **A new database only:** run `npx prisma db seed` once against it, with `ADMIN_EMAIL`
   and `ADMIN_PASSWORD` set in your shell. It creates the first building and the two admin
   accounts described under "Set up on your own machine". Both get the same password:
   sign in as each and change it in Settings.
5. **Check** what [BLOCKERS.md](BLOCKERS.md) lists under things that could not be verified
   locally: email, translation, uploads and the schedule all need a real deployment.

### Branches and previews

`vercel.json` turns automatic deployments off for the branches `integration` and `phase-*`
(and `claude/*`). A preview deployment may run with the production `DATABASE_URL`, and code
whose migrations have not been applied must not run against production data. Work in
progress therefore lives on branches with those names.

### Translating ahead of time

```bash
npx tsx scripts/prewarm-translations.ts
```

Translates the three interface string files and every stored post and comment into the five
other languages, and stores the results, so that the first visitor in each language does not
wait for it. It needs `ANTHROPIC_API_KEY` and `DATABASE_URL`, reads `.env` and then
`.env.local`, and skips what is already stored. Optional: the app translates on demand
anyway.
