# game-trax

A private log of games between two people. Each person signs in with a username, a password, and a code from an authenticator app (TOTP). Results are stored in D1, and everyone sees the same record.

## Setup (no terminal needed)

1. **Create the database.** Storage & Databases → D1 → Create, named `game-trax`. Put its ID in `database_id` in `wrangler.toml`.

2. **Create the tables.** Open the database's Console and run `migrations/0001_init.sql`, `migrations/0002_seed_history.sql` (sample data), and `migrations/0003_allowed_usernames.sql`, in that order.

3. **Set the Worker secret.** In the Worker, go to Settings → Variables and Secrets, and add `SESSION_SECRET` as a **Secret**: a long random string used to sign cookies.

4. **Deploy.** Save and deploy the Worker. Cloudflare builds from the `main` branch.

5. **Create the login.** The app has no sign-up page. Accounts are created directly in the database, so you'll need to add a login before you can sign in. Ask for help adding the setup flow back if you need another login later.

6. **Sign in.** Enter the username and the password, then the current code.

## Local development

Create `.dev.vars` (gitignored) with `SESSION_SECRET`. Then run `npm run db:migrate:local` and `npm run dev`.

## Notes

- Sample data is placeholder content. Delete the `sample-*` rows in the Console, and add your own history with the Log a game tab.
- Players and games can be added on the Players & games tab. A name can't be reused, ignoring case. A player or game with results can't be removed until those results are deleted.
- Sessions last 12 hours. Logout clears the cookie in this browser only.
- Sign-in is limited to three wrong codes per attempt. The username and password step is not rate limited yet.
- The password hash and authenticator key are stored in D1. Anyone with D1 Console access can read them.
- Preview deployments use the same D1 database as production. Changes made through a preview change your real data.
