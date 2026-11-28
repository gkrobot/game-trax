# game-trax

A private log of games between two people. Build test: this line changed. Each person signs in with a username, a password, and a code from an authenticator app (TOTP). Results are stored in D1, and everyone sees the same record.

## Setup (no terminal needed)

1. **Create the database.** Storage & Databases → D1 → Create, named `game-trax`. Put its ID in `database_id` in `wrangler.toml`.

2. **Create the tables.** Open the database's Console and run `migrations/0001_init.sql`, `migrations/0002_seed_history.sql` (sample data), and `migrations/0003_allowed_usernames.sql`, in that order.

3. **Allow usernames.** In the Console, add each person's username to the allowed list:
   ```sql
   INSERT INTO allowed_usernames (username) VALUES ('your-username');
   ```
   Each username can set up its account once.

4. **Set the Worker secrets.** In the Worker, go to Settings → Variables and Secrets:
   - `SETUP_TOKEN`: **Secret**, a long random string. Each person types it once on the setup page.
   - `SESSION_SECRET`: **Secret**, another long random string. Used to sign cookies.

5. **Deploy.** Save and deploy the Worker. Cloudflare builds from the `main` branch.

6. **Set up the account.** Open the Worker's URL in Safari. Tap "First time? Set up your login," then enter the username, a password of at least 12 characters, and the setup token. The page shows an authenticator key. Add it to Passwords or your authenticator app with "Enter setup key," then enter the 6-digit code to confirm. Setup can only run once for each username.

7. **Sign in.** Enter the username and the password, then the current code.

## Local development

Create `.dev.vars` (gitignored) with `SETUP_TOKEN` and `SESSION_SECRET`. Then run `npm run db:migrate:local` and `npm run dev`. Open the local URL to set up an account against the local database.

## Notes

- Sample data is placeholder content. Delete the `sample-*` rows in the Console, and add your own history with the Log a game tab.
- Players and games can be added on the Players & games tab. A name can't be reused, ignoring case. A player or game with results can't be removed until those results are deleted.
- Sessions last 12 hours. Logout clears the cookie in this browser only.
- Sign-in is limited to three wrong codes per attempt. The username and password step is not rate limited yet.
- The password hash and authenticator key are stored in D1. Anyone with D1 Console access can read them.
- Preview deployments use the same D1 database as production. Changes made through a preview change your real data.
