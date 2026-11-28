// Players, games, and results: validation, queries, and stats.

export type Json = Record<string, unknown>;
export type Result = { status: number; body: Json };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : null;
}

function isValidDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Error && /UNIQUE constraint failed/i.test(err.message);
}

function newId(): string {
  return crypto.randomUUID();
}

export async function listPlayers(db: D1Database): Promise<Result> {
  const { results } = await db.prepare("SELECT id, name FROM players ORDER BY rowid").all();
  return { status: 200, body: { players: results } };
}

export async function createPlayer(db: D1Database, fields: Json): Promise<Result> {
  const name = text(fields.name, 40);
  if (!name) return { status: 400, body: { error: "name is required (up to 40 characters)" } };
  try {
    const id = newId();
    await db
      .prepare("INSERT INTO players (id, name, created_at) VALUES (?, ?, ?)")
      .bind(id, name, new Date().toISOString())
      .run();
    return { status: 201, body: { id, name } };
  } catch (err) {
    if (isUniqueViolation(err)) return { status: 409, body: { error: "a player with that name already exists" } };
    throw err;
  }
}

export async function deletePlayer(db: D1Database, id: string): Promise<Result> {
  const used = await db.prepare("SELECT COUNT(*) AS n FROM results WHERE winner_id = ?").bind(id).first<{ n: number }>();
  if ((used?.n ?? 0) > 0) return { status: 409, body: { error: "this player has recorded wins; delete those results first" } };
  await db.prepare("DELETE FROM players WHERE id = ?").bind(id).run();
  return { status: 200, body: { ok: true } };
}

export async function listGames(db: D1Database): Promise<Result> {
  const { results } = await db.prepare("SELECT id, name FROM games ORDER BY name").all();
  return { status: 200, body: { games: results } };
}

export async function createGame(db: D1Database, fields: Json): Promise<Result> {
  const name = text(fields.name, 60);
  if (!name) return { status: 400, body: { error: "name is required (up to 60 characters)" } };
  try {
    const id = newId();
    await db
      .prepare("INSERT INTO games (id, name, created_at) VALUES (?, ?, ?)")
      .bind(id, name, new Date().toISOString())
      .run();
    return { status: 201, body: { id, name } };
  } catch (err) {
    if (isUniqueViolation(err)) return { status: 409, body: { error: "a game with that name already exists" } };
    throw err;
  }
}

export async function deleteGame(db: D1Database, id: string): Promise<Result> {
  const used = await db.prepare("SELECT COUNT(*) AS n FROM results WHERE game_id = ?").bind(id).first<{ n: number }>();
  if ((used?.n ?? 0) > 0) return { status: 409, body: { error: "this game has recorded results; delete those first" } };
  await db.prepare("DELETE FROM games WHERE id = ?").bind(id).run();
  return { status: 200, body: { ok: true } };
}

// Validates a result's fields and confirms the game and winner exist.
async function checkResult(db: D1Database, fields: Json): Promise<{ error: string } | { played_on: string; game_id: string; winner_id: string }> {
  if (!isValidDate(fields.played_on)) return { error: "played_on must be a real date (YYYY-MM-DD)" };
  if (typeof fields.game_id !== "string" || typeof fields.winner_id !== "string") {
    return { error: "game_id and winner_id are required" };
  }
  const game = await db.prepare("SELECT id FROM games WHERE id = ?").bind(fields.game_id).first();
  if (!game) return { error: "unknown game" };
  const winner = await db.prepare("SELECT id FROM players WHERE id = ?").bind(fields.winner_id).first();
  if (!winner) return { error: "unknown winner" };
  return { played_on: fields.played_on, game_id: fields.game_id, winner_id: fields.winner_id };
}

export async function listResults(db: D1Database, url: URL): Promise<Result> {
  const game = url.searchParams.get("game");
  const player = url.searchParams.get("player");
  const { results } = await db
    .prepare(
      `SELECT r.id, r.played_on, r.game_id, g.name AS game_name, r.winner_id, p.name AS winner_name
         FROM results r
         JOIN games g ON g.id = r.game_id
         JOIN players p ON p.id = r.winner_id
        WHERE (?1 IS NULL OR r.game_id = ?1)
          AND (?2 IS NULL OR r.winner_id = ?2)
        ORDER BY r.played_on DESC, r.created_at DESC`,
    )
    .bind(game, player)
    .all();
  return { status: 200, body: { results } };
}

export async function createResult(db: D1Database, fields: Json): Promise<Result> {
  const checked = await checkResult(db, fields);
  if ("error" in checked) return { status: 400, body: { error: checked.error } };
  const id = newId();
  await db
    .prepare("INSERT INTO results (id, played_on, game_id, winner_id, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(id, checked.played_on, checked.game_id, checked.winner_id, new Date().toISOString())
    .run();
  return { status: 201, body: { id } };
}

export async function updateResult(db: D1Database, id: string, fields: Json): Promise<Result> {
  const checked = await checkResult(db, fields);
  if ("error" in checked) return { status: 400, body: { error: checked.error } };
  const result = await db
    .prepare("UPDATE results SET played_on = ?, game_id = ?, winner_id = ? WHERE id = ?")
    .bind(checked.played_on, checked.game_id, checked.winner_id, id)
    .run();
  if (result.meta.changes === 0) return { status: 404, body: { error: "not found" } };
  return { status: 200, body: { ok: true } };
}

export async function deleteResult(db: D1Database, id: string): Promise<Result> {
  await db.prepare("DELETE FROM results WHERE id = ?").bind(id).run();
  return { status: 200, body: { ok: true } };
}

// Overall wins per player, and per-game totals with each player's wins.
export async function getStats(db: D1Database): Promise<Result> {
  const total = await db.prepare("SELECT COUNT(*) AS n FROM results").first<{ n: number }>();
  const totalGames = total?.n ?? 0;

  const { results: players } = await db
    .prepare(
      `SELECT p.id, p.name, COUNT(r.id) AS wins
         FROM players p LEFT JOIN results r ON r.winner_id = p.id
        GROUP BY p.id ORDER BY p.rowid`,
    )
    .all();

  const { results: games } = await db
    .prepare(
      `SELECT g.id, g.name, COUNT(r.id) AS plays, MAX(r.played_on) AS last_played
         FROM games g LEFT JOIN results r ON r.game_id = g.id
        GROUP BY g.id ORDER BY plays DESC, g.name`,
    )
    .all<{ id: string; name: string; plays: number; last_played: string | null }>();

  const { results: winsByGame } = await db
    .prepare("SELECT game_id, winner_id, COUNT(*) AS wins FROM results GROUP BY game_id, winner_id")
    .all<{ game_id: string; winner_id: string; wins: number }>();

  const perGame = games.map((g) => ({
    ...g,
    wins: winsByGame.filter((w) => w.game_id === g.id).map((w) => ({ player_id: w.winner_id, wins: w.wins })),
  }));

  return { status: 200, body: { totalGames, players, games: perGame } };
}

const MAX_BACKUP_ROWS = 20000;
const BACKUP_FORMAT = "game-trax-backup";

function backupId(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= 100 ? value : null;
}

// Everything in one JSON document, in the format importData reads back.
export async function exportData(db: D1Database): Promise<Result> {
  const [players, games, results] = await Promise.all([
    db.prepare("SELECT id, name FROM players ORDER BY rowid").all(),
    db.prepare("SELECT id, name FROM games ORDER BY rowid").all(),
    db.prepare("SELECT id, played_on, game_id, winner_id FROM results ORDER BY played_on, rowid").all(),
  ]);
  return {
    status: 200,
    body: {
      format: BACKUP_FORMAT,
      version: 1,
      exported_at: new Date().toISOString(),
      players: players.results,
      games: games.results,
      results: results.results,
    },
  };
}

// Adds or updates players, games, and results by ID. Safe to run more than once.
// Everything runs in one batch, so a bad row changes nothing.
export async function importData(db: D1Database, body: Json): Promise<Result> {
  const bad = (error: string): Result => ({ status: 400, body: { error } });
  if (body.format !== BACKUP_FORMAT || body.version !== 1) {
    return bad("this isn't a game-trax backup (format game-trax-backup, version 1)");
  }
  if (!Array.isArray(body.players) || !Array.isArray(body.games) || !Array.isArray(body.results)) {
    return bad("backup must include players, games, and results lists");
  }
  const players = body.players as Json[];
  const games = body.games as Json[];
  const results = body.results as Json[];
  if (players.length + games.length + results.length > MAX_BACKUP_ROWS) {
    return bad("backup is too large");
  }

  const now = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];

  for (const p of players) {
    const id = backupId(p?.id);
    const name = text(p?.name, 40);
    if (!id || !name) return bad("each player needs an id and a name (up to 40 characters)");
    statements.push(
      db
        .prepare(
          "INSERT INTO players (id, name, created_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name",
        )
        .bind(id, name, now),
    );
  }

  for (const g of games) {
    const id = backupId(g?.id);
    const name = text(g?.name, 60);
    if (!id || !name) return bad("each game needs an id and a name (up to 60 characters)");
    statements.push(
      db
        .prepare(
          "INSERT INTO games (id, name, created_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name",
        )
        .bind(id, name, now),
    );
  }

  for (const r of results) {
    const id = backupId(r?.id);
    const gameId = backupId(r?.game_id);
    const winnerId = backupId(r?.winner_id);
    if (!id || !gameId || !winnerId || !isValidDate(r?.played_on)) {
      return bad("each result needs an id, a real played_on date, a game_id, and a winner_id");
    }
    statements.push(
      db
        .prepare(
          `INSERT INTO results (id, played_on, game_id, winner_id, created_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET played_on = excluded.played_on,
             game_id = excluded.game_id, winner_id = excluded.winner_id`,
        )
        .bind(id, r.played_on, gameId, winnerId, now),
    );
  }

  try {
    await db.batch(statements);
  } catch (err) {
    if (isUniqueViolation(err)) {
      return bad("a player or game name in the backup is already used by a different entry");
    }
    if (err instanceof Error && /FOREIGN KEY constraint failed/i.test(err.message)) {
      return bad("a result points to a game or player that isn't in the backup or the database");
    }
    throw err;
  }
  return { status: 200, body: { ok: true, players: players.length, games: games.length, results: results.length } };
}
