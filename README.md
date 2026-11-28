<p align="center">
  <img src="public/brand/game-trax-wordmark.svg" alt="game-trax" width="260">
</p>

<p align="center">
  A private log of games between two people. Runs on Cloudflare Workers with a D1 database.
  Sign in with a username, a password, and a code from your authenticator app.
</p>

---

## Features

- **Log a game:** pick the date and game, choose the winner, and save. Log several games in a row without re-entering the date or game.
- **Stats:** overall wins for each player, and a breakdown by game with each player's wins and the last time that game was played.
- **History:** every result by date. Filter by game or winner, and edit or delete any result.
- **Players & games:** add players and games as you need them. A name can't be reused, ignoring case.
- **Backup:** download everything as a JSON file, and restore it later. Restoring adds or updates items by ID.

## Setup (no terminal needed)

1. **Create the database.** In the Cloudflare dashboard, go to Storage & Databases → D1 → Create, and name it `game-trax`. Put its ID in `database_id` in `wrangler.toml`.

2. **Create the tables.** Open the database's Console and run `migrations/0001_init.sql`, `migrations/0002_seed_history.sql` (sample data), and `migrations/0003_allowed_usernames.sql`, in that order.

3. **Set the Worker secret.** In the Worker, go to Settings → Variables and Secrets, and add `SESSION_SECRET` as a **Secret**: a long random string used to sign cookies.

4. **Deploy.** Save and deploy the Worker. Cloudflare builds from the `main` branch.

5. **Add your login.** There is no sign-up page, so accounts are created in the database. See the note below.

6. **Sign in.** Enter the username and the password, then the current code from your authenticator app.

Optional cleanup: the `SETUP_TOKEN` secret from earlier versions is no longer used. Delete it in the dashboard.

## Local development

Create `.dev.vars` (gitignored) with `SESSION_SECRET`. Then run:

```sh
npm install
npm run db:migrate:local
npm run dev
```

Accounts live in the database, so you'll need to add one to the local database before you can sign in.

## Project layout

| Path | What it holds |
| --- | --- |
| `src/index.ts` | Routes, sign-in, sessions, and security headers |
| `src/data.ts` | Players, games, results, and stats |
| `src/crypto.ts`, `src/totp.ts` | Password hashing and authenticator codes |
| `public/` | The single-page app: HTML, CSS, and vanilla JavaScript |
| `public/brand/` | Logos and icons: wordmark, mark, badge, monogram, favicons, and the home screen icon |
| `migrations/` | D1 schema and sample data, applied in order |

## Notes and security

- Results are stored in D1. Anyone with D1 Console access can read them, along with the password hashes and authenticator keys, so keep your Cloudflare account protected with two-factor authentication.
- Sessions are signed cookies that expire after 12 hours. Logout clears the cookie in this browser only.
- Sign-in allows three wrong codes per attempt. The password step is not rate limited yet.
- `wrangler.toml` has an empty `[previews]` block, so branch previews use the production database. Changes made through a preview change your real data.
- `migrations/0002_seed_history.sql` is placeholder data. Delete the `sample-*` rows in the Console and add your own history.
