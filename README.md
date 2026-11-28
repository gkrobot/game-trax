# game-trax

A private log of games between people: who won, which game, and when. Each person has a separate login with their own authenticator (TOTP) entry. Everyone sees the same record.

## Setup

1. **Create the database.** Storage & Databases → D1 → Create, named `game-trax`. Put its ID in `database_id` in `wrangler.toml`.
2. **Create the tables.** Open the database's Console and run `migrations/0001_init.sql`, `migrations/0002_seed_history.sql` (sample data), and `migrations/0003_allowed_usernames.sql`, in that order. (With a terminal: `npm run db:migrate:remote`.) To load your own history, add it in the Console and delete the sample rows.
3. **Set the Worker secrets** (Settings → Variables and Secrets):
   - `SETUP_TOKEN` (Secret): a long random string. Each person types it once during their setup.
   - `SESSION_SECRET` (Secret): another long random string. Used to sign cookies.
4. **Choose who can set up a login.** Add each username to the `allowed_usernames` table in the Console, for example `INSERT INTO allowed_usernames (username) VALUES ('your-username');`. Each username can set up its account once.
5. **Deploy.** Save and deploy the Worker.
6. **Set up logins.** Each person opens the Worker URL, chooses "First time? Set up your login", enters their username, a password of at least 12 characters, and the setup token. They add the key to their authenticator app, then enter the 6-digit code. Setup for each username can only run once.

## Local development

Create `.dev.vars` (gitignored) with `SETUP_TOKEN` and `SESSION_SECRET`, run `npm run db:migrate:local`, then `npm run dev`.

## Data

- **Players** and **games** can be added on the Players & games tab. A name can't be reused, ignoring case. A player or game with recorded results can't be removed until those results are deleted.
- **Results** are one row per game: date, game, winner. Log them on the Log a game tab (pick the game, then tap the winner). Edit or delete them on the History tab.
- **Sample data** (`0002_seed_history.sql`) is placeholder content. Your real history is not in this repo.

## Notes

- Sessions last 12 hours. Sign-in pending codes are limited to three wrong tries.
- The password step isn't rate limited yet.
- Anyone with D1 Console access can read the password hashes and authenticator secrets.
