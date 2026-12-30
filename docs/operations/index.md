---
icon: lucide/server
---

# Operations

This section covers deployment and maintenance tasks for diff·log.

## Deployment

diff·log is deployed to Cloudflare Pages with a D1 database for sync storage.

### Deploy to Production

```bash
bun run deploy
```

This builds the app and deploys to Cloudflare Pages. The command:

1. Runs `bun run build` to bundle TypeScript and CSS
2. Runs `wrangler pages deploy .svelte-kit/cloudflare` to upload to Cloudflare

### Database Migrations

Apply migrations to the production D1 database:

```bash
bun run db:migrate
```

For local development, migrations are applied automatically when running `bun run dev` (via `bun run dev:migrate && vite dev`).

Deploys from `main` run migrations first, then upload the site and the reminders Worker.

### Reminders Worker

Cloudflare Pages can't run on a schedule, so `src/workers/reminders/` is a Worker of its own. Every 15 minutes it sends the reminders that are due. See [how reminders work](../architecture/reminders.md).

It signs its messages with a private key, stored as a secret. The public half is `VAPID_PUBLIC_KEY` in `src/lib/utils/reminders.ts`. For local use, put the private one in `src/workers/reminders/.dev.vars`, which git ignores.

```bash
bunx wrangler secret put VAPID_PRIVATE_KEY --config src/workers/reminders/wrangler.toml
bunx wrangler tail difflog-reminders   # Watch it run
```

Keep a copy of the private key. With a new pair, everyone has to turn reminders off and on again.

### Security Headers

`src/hooks.server.ts` sets the headers for pages and the API, `_headers` for static files, and `svelte.config.js` has the content security policy. The browser refuses to call any site not listed there, so a new AI provider needs an entry in `connect-src`.

### Rate Limiting

The app locks a profile for a while after repeated wrong passwords, but doesn't limit requests per visitor. Add that in the Cloudflare dashboard (**Security → WAF → Rate limiting rules**), counting by IP address. How many rules you can have depends on the plan, so in order of importance:

| Path | Suggested limit | Why |
|------|-----------------|-----|
| `/api/share-code/*`, `/api/cli/auth/*` | 60 a minute | Slows down guessing of short-lived codes. The CLI and the share dialog poll these. |
| `/api/profile/*` | 60 a minute | Slows down password guessing across many profiles, and mass creation |
| `/api/feeds`, `/api/fetch-article` | 20 a minute | Each request makes our server fetch other sites |

## CLI Releases

Releases of the standalone `difflog` CLI are driven by `.github/workflows/cli.yml`.

The workflow watches `package.json` on pushes to `main`. When it sees a new `cliVersion` value (and no matching `cli-vX.Y.Z` GitHub release yet), it:

1. Builds three binaries with `bun build --compile`:
    - `difflog-linux-x64`
    - `difflog-darwin-arm64`
    - `difflog-darwin-x64`
2. Creates a GitHub release tagged `cli-vX.Y.Z` with auto-generated release notes (`--generate-notes`) using the previous `cli-v*` tag as the comparison base
3. Uploads the three binaries as release assets

To cut a CLI release: bump `cliVersion` in `package.json`, commit (e.g. `release: cli vX.Y.Z`), and push to `main`. The workflow handles the rest. The web version (`version` field) is independent — they do not need to move together.

## Maintenance

### Profile Cleanup

The cleanup command identifies and removes stale profiles from the database. Profiles are considered stale if their `updated_at` timestamp is older than a threshold (default: 180 days).

```bash
# List stale profiles (dry-run, local database)
bun run cleanup --days 180

# List stale profiles from production
bun run cleanup --days 180 --remote

# Delete stale profiles from production
bun run cleanup --days 180 --remote --confirm
```

#### Options

| Option | Description |
|--------|-------------|
| `--days <n>` | Profiles older than n days are stale (default: 180) |
| `--remote` | Query production database instead of local |
| `--confirm` | Actually delete profiles (dry-run by default) |

#### What Gets Deleted

When a profile is deleted, the database cascades the deletion to:

- All **diffs** associated with the profile
- All **stars** associated with the profile

The cleanup output shows counts of diffs and stars that will be affected before deletion.

#### Example Output

```
Searching for profiles inactive for 180+ days (production database)...

Found 2 stale profile(s):

────────────────────────────────────────────────────────────────────────────────
ID:           abc123-def456-...
Name:         old-project
Last updated: Jul 15, 2025 (196 days ago)
Content sync: Aug 1, 2025
Created:      Jan 10, 2025
Diffs:        12
Stars:        5
────────────────────────────────────────────────────────────────────────────────
...

Summary: 2 profiles, 24 diffs, 8 stars

Dry run - no changes made.
To delete these profiles, run with --confirm flag.
```
