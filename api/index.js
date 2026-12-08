// server/api.ts
import "dotenv/config";
import express from "express";
import { createExpressMiddleware } from "@trpc/server/adapters/express";

// shared/const.ts
var COOKIE_NAME = "app_session_id";
var ONE_YEAR_MS = 1e3 * 60 * 60 * 24 * 365;
var AXIOS_TIMEOUT_MS = 3e4;
var UNAUTHED_ERR_MSG = "Please login (10001)";
var NOT_ADMIN_ERR_MSG = "You do not have required permission (10002)";
var OAUTH_STATE_COOKIE = "__Host-oauth_state";
var decodeOAuthState = (state) => {
  let decoded;
  try {
    decoded = atob(state);
  } catch {
    return { redirectUri: "" };
  }
  try {
    const parsed = JSON.parse(decoded);
    if (parsed && typeof parsed.redirectUri === "string") return parsed;
  } catch {
  }
  return { redirectUri: decoded };
};

// server/_core/oauth.ts
import { parse as parseCookieHeader2 } from "cookie";

// server/db.ts
import { and, asc, desc, eq, gt, gte, inArray, lt, ne, sql, or } from "drizzle-orm";

// server/gameStatus.ts
function matchupKey(firstTeam, secondTeam) {
  return [firstTeam, secondTeam].sort().join("-");
}
var POSTSEASON_LABEL = /^(?:WILD CARD|DIVISIONAL|CONF CHAMP|SUPER BOWL|POSTSEASON)\b/i;
function sameWeek(left, right) {
  const leftPost = Boolean(left && POSTSEASON_LABEL.test(left));
  const rightPost = Boolean(right && POSTSEASON_LABEL.test(right));
  if (left && right && (leftPost || rightPost)) return leftPost && rightPost && left.toUpperCase() === right.toUpperCase();
  const leftWeek = left?.match(/\d+/)?.[0];
  const rightWeek = right?.match(/\d+/)?.[0];
  return !leftWeek || !rightWeek || leftWeek === rightWeek;
}
function findOfficialScoreForGame(scores, game) {
  return scores.find((score) => matchupKey(score.awayTeamCode, score.homeTeamCode) === matchupKey(game.teamCode, game.opponentCode) && sameWeek(score.weekLabel, game.weekLabel));
}
function attachOfficialScore(game, scores) {
  const score = findOfficialScoreForGame(scores, game);
  return { ...game, gameState: score?.gameState ?? null, awayScore: score?.awayScore ?? null, homeScore: score?.homeScore ?? null, nflHighlightUrl: score?.nflHighlightUrl ?? null };
}

// server/gameTicketWindow.ts
var JST_OFFSET_MS = 9 * 60 * 60 * 1e3;
var WEEK_MS = 7 * 24 * 60 * 60 * 1e3;
function latestWednesdaySixJst(now) {
  const jst = new Date(now.getTime() + JST_OFFSET_MS);
  const daysSinceWednesday = (jst.getUTCDay() - 3 + 7) % 7;
  let cutoff = new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate() - daysSinceWednesday, -3));
  if (now.getTime() < cutoff.getTime()) cutoff = new Date(cutoff.getTime() - WEEK_MS);
  return cutoff;
}
function isOfficialFinal(game) {
  return Boolean(game?.gameState && /final|completed|post/i.test(game.gameState));
}
function isWithinJstReplayWindow(game, now) {
  return isOfficialFinal(game) && new Date(game.kickoffAt).getTime() >= latestWednesdaySixJst(now).getTime();
}
function regularWeekNumber(game) {
  if (game?.seasonPhase !== "regular") return null;
  const week = game?.weekLabel?.match(/WEEK\s*(\d+)/i)?.[1];
  return week ? Number(week) : null;
}
function getRegularSeasonByeWeek({
  now,
  scheduledGame,
  latestCompletedGame,
  activeGame
}) {
  if (activeGame && !isOfficialFinal(activeGame)) {
    return void 0;
  }
  const nextWeek = regularWeekNumber(scheduledGame);
  const previousWeek = regularWeekNumber(latestCompletedGame);
  if (!scheduledGame || !latestCompletedGame || nextWeek === null || previousWeek === null) {
    return void 0;
  }
  if (nextWeek !== previousWeek + 2 || isWithinJstReplayWindow(latestCompletedGame, now)) {
    return void 0;
  }
  const activeWeek = regularWeekNumber(activeGame);
  if (activeWeek === previousWeek + 1) {
    return void 0;
  }
  const daysUntilNext = (new Date(scheduledGame.kickoffAt).getTime() - now.getTime()) / (24 * 60 * 60 * 1e3);
  if (daysUntilNext < 6) {
    return void 0;
  }
  return { weekLabel: `WEEK ${previousWeek + 1}`, nextGameWeekLabel: scheduledGame.weekLabel };
}
function selectGameTicketGame({
  now,
  activeGame,
  latestCompletedGame,
  scheduledGame,
  skipReplayWindow = false,
  forceLastGame = false
}) {
  if (forceLastGame && latestCompletedGame && isWithinJstReplayWindow(latestCompletedGame, now)) return latestCompletedGame;
  if (activeGame && !isOfficialFinal(activeGame)) return activeGame;
  if (!skipReplayWindow && latestCompletedGame && isWithinJstReplayWindow(latestCompletedGame, now)) return latestCompletedGame;
  return scheduledGame ?? activeGame ?? latestCompletedGame;
}

// server/leagueDashboardPayload.ts
function selectRelevantCalendarGames(games, favoriteTeamCode, now) {
  const windowEnd = now.getTime() + 7 * 24 * 60 * 60 * 1e3;
  const japanDayParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(now);
  const japanDayValue = (type) => Number(japanDayParts.find((part) => part.type === type)?.value);
  const japanDayStart = Date.UTC(japanDayValue("year"), japanDayValue("month") - 1, japanDayValue("day")) - 9 * 60 * 60 * 1e3;
  const seen = /* @__PURE__ */ new Set();
  return games.filter((game) => {
    const kickoff = new Date(game.kickoffAt).getTime();
    const isFavoriteSchedule = game.teamCode === favoriteTeamCode || game.opponentCode === favoriteTeamCode;
    const isTodayOrUpcomingLeagueGame = kickoff >= japanDayStart && kickoff < windowEnd;
    if (!isFavoriteSchedule && !isTodayOrUpcomingLeagueGame) return false;
    const key = `${new Date(game.kickoffAt).toISOString()}:${[game.teamCode, game.opponentCode].sort().join("-")}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// server/officialFeedDeduplication.ts
function canonicalOfficialFeedUrl(value) {
  try {
    const url = new URL(value.trim());
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, "");
    url.hash = "";
    for (const key of Array.from(url.searchParams.keys())) {
      if (/^(?:utm_|fbclid$|gclid$|mc_[a-z]+)/i.test(key)) url.searchParams.delete(key);
    }
    const normalizedPath = url.pathname.replace(/\/+$/, "") || "/";
    return `${url.protocol}//${url.hostname}${normalizedPath}${url.search}`;
  } catch {
    return value.trim().replace(/\/+$/, "").toLowerCase();
  }
}
function normalizeOfficialFeedTitle(value) {
  return value.normalize("NFKC").toLowerCase().replace(/[’'"`´]/g, "").replace(/[^a-z0-9\u3040-\u30ff\u3400-\u9fff]+/gi, " ").trim();
}
function sourceRank(sourceKind) {
  if (sourceKind === "team_official") return 0;
  if (sourceKind === "nfl_official") return 1;
  if (sourceKind === "pft") return 2;
  return 3;
}
function dedupeOfficialFeedItems(items, limit) {
  const ordered = [...items].sort((left, right) => {
    const sourceDifference = sourceRank(left.sourceKind) - sourceRank(right.sourceKind);
    if (sourceDifference) return sourceDifference;
    return right.publishedAt.getTime() - left.publishedAt.getTime();
  });
  const seenUrls = /* @__PURE__ */ new Set();
  const seenTitles = /* @__PURE__ */ new Set();
  const output = [];
  for (const item of ordered) {
    const urlKey = canonicalOfficialFeedUrl(item.sourceUrl);
    const titleKey = normalizeOfficialFeedTitle(item.title);
    if (urlKey && seenUrls.has(urlKey) || titleKey && seenTitles.has(titleKey)) continue;
    if (urlKey) seenUrls.add(urlKey);
    if (titleKey) seenTitles.add(titleKey);
    output.push(item);
    if (limit && output.length >= limit) break;
  }
  return output;
}

// server/db.ts
import { drizzle } from "drizzle-orm/mysql2";

// drizzle/schema.ts
import { boolean, double, index, int, mysqlEnum, mysqlTable, text, timestamp, tinyint, uniqueIndex, varchar } from "drizzle-orm/mysql-core";
var users = mysqlTable("users", {
  /**
   * Surrogate primary key. Auto-incremented numeric value managed by the database.
   * Use this for relations between tables.
   */
  id: int("id").autoincrement().primaryKey(),
  /** Manus OAuth identifier (openId) returned from the OAuth callback. Unique per user. */
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull()
});
var officialFeedItems = mysqlTable("official_feed_items", {
  id: int("id").autoincrement().primaryKey(),
  externalId: varchar("external_id", { length: 191 }).notNull(),
  teamCode: varchar("team_code", { length: 3 }).notNull(),
  sourceKind: mysqlEnum("source_kind", ["team_official", "nfl_official", "pft", "cbs", "local"]).notNull(),
  sourceName: varchar("source_name", { length: 128 }).notNull(),
  sourceUrl: varchar("source_url", { length: 1024 }).notNull(),
  title: text("title").notNull(),
  summary: text("summary"),
  /** Generated from a transient fetch of the official source; article bodies are never persisted. */
  japaneseSummary: text("japanese_summary"),
  japaneseSummaryFetchedAt: timestamp("japanese_summary_fetched_at"),
  /** Detailed English summary generated from a transient official article fetch; article bodies are never persisted. */
  englishSummary: text("english_summary"),
  englishSummaryFetchedAt: timestamp("english_summary_fetched_at"),
  category: mysqlEnum("category", ["news", "injury", "transaction"]).notNull().default("news"),
  publishedAt: timestamp("published_at").notNull(),
  fetchedAt: timestamp("fetched_at").defaultNow().notNull()
}, (table) => [
  uniqueIndex("official_feed_items_external_id_uq").on(table.externalId),
  index("official_feed_items_team_published_idx").on(table.teamCode, table.publishedAt)
]);
var officialGames = mysqlTable("official_games", {
  id: int("id").autoincrement().primaryKey(),
  externalId: varchar("external_id", { length: 191 }).notNull(),
  teamCode: varchar("team_code", { length: 3 }).notNull(),
  opponentCode: varchar("opponent_code", { length: 3 }).notNull(),
  homeAway: mysqlEnum("home_away", ["home", "away"]).notNull(),
  seasonPhase: mysqlEnum("season_phase", ["preseason", "regular", "postseason"]).notNull(),
  weekLabel: varchar("week_label", { length: 32 }),
  kickoffAt: timestamp("kickoff_at").notNull(),
  venue: varchar("venue", { length: 191 }),
  broadcast: varchar("broadcast", { length: 191 }),
  sourceUrl: varchar("source_url", { length: 1024 }).notNull(),
  /** Optional individual DAZN event URL, filled only from a published structured source. */
  daznUrl: varchar("dazn_url", { length: 1024 }),
  daznSourceUrl: varchar("dazn_source_url", { length: 1024 }),
  daznMatchedAt: timestamp("dazn_matched_at"),
  fetchedAt: timestamp("fetched_at").defaultNow().notNull()
}, (table) => [
  uniqueIndex("official_games_external_id_uq").on(table.externalId),
  index("official_games_team_kickoff_idx").on(table.teamCode, table.kickoffAt),
  index("official_games_dazn_url_idx").on(table.daznUrl)
]);
var officialRosterEntries = mysqlTable("official_roster_entries", {
  id: int("id").autoincrement().primaryKey(),
  externalId: varchar("external_id", { length: 191 }).notNull(),
  teamCode: varchar("team_code", { length: 3 }).notNull(),
  playerName: varchar("player_name", { length: 191 }).notNull(),
  jerseyNumber: varchar("jersey_number", { length: 16 }),
  position: varchar("position", { length: 24 }).notNull(),
  rosterStatus: varchar("roster_status", { length: 96 }).notNull(),
  sourceUrl: varchar("source_url", { length: 1024 }).notNull(),
  fetchedAt: timestamp("fetched_at").defaultNow().notNull()
}, (table) => [
  uniqueIndex("official_roster_entries_external_id_uq").on(table.externalId),
  index("official_roster_entries_team_status_idx").on(table.teamCode, table.rosterStatus)
]);
var externalAvailabilityInsights = mysqlTable("external_availability_insights", {
  id: int("id").autoincrement().primaryKey(),
  externalId: varchar("external_id", { length: 191 }).notNull(),
  teamCode: varchar("team_code", { length: 3 }).notNull(),
  playerName: varchar("player_name", { length: 191 }).notNull(),
  statusLabel: varchar("status_label", { length: 64 }).notNull(),
  headline: text("headline").notNull(),
  sourceName: varchar("source_name", { length: 128 }).notNull(),
  sourceUrl: varchar("source_url", { length: 1024 }).notNull(),
  publishedAt: timestamp("published_at").notNull(),
  fetchedAt: timestamp("fetched_at").defaultNow().notNull()
}, (table) => [
  uniqueIndex("external_availability_insights_external_id_uq").on(table.externalId),
  index("external_availability_insights_team_published_idx").on(table.teamCode, table.publishedAt)
]);
var officialStandings = mysqlTable("official_standings", {
  id: int("id").autoincrement().primaryKey(),
  externalId: varchar("external_id", { length: 191 }).notNull(),
  season: int("season").notNull(),
  seasonType: varchar("season_type", { length: 24 }).notNull(),
  teamCode: varchar("team_code", { length: 3 }).notNull(),
  wins: int("wins").notNull(),
  losses: int("losses").notNull(),
  ties: int("ties").notNull(),
  pct: varchar("pct", { length: 12 }).notNull(),
  pointsFor: int("points_for"),
  pointsAgainst: int("points_against"),
  sourceUrl: varchar("source_url", { length: 1024 }).notNull(),
  fetchedAt: timestamp("fetched_at").defaultNow().notNull()
}, (table) => [
  uniqueIndex("official_standings_external_id_uq").on(table.externalId),
  index("official_standings_season_team_idx").on(table.season, table.teamCode)
]);
var officialScoreboardGames = mysqlTable("official_scoreboard_games", {
  id: int("id").autoincrement().primaryKey(),
  externalId: varchar("external_id", { length: 191 }).notNull(),
  season: int("season").notNull(),
  seasonPhase: mysqlEnum("season_phase", ["preseason", "regular", "postseason"]).notNull(),
  weekLabel: varchar("week_label", { length: 32 }),
  awayTeamCode: varchar("away_team_code", { length: 3 }).notNull(),
  homeTeamCode: varchar("home_team_code", { length: 3 }).notNull(),
  awayScore: int("away_score"),
  homeScore: int("home_score"),
  gameState: varchar("game_state", { length: 32 }).notNull(),
  /** Official local calendar date for a completed game when a kickoff time is no longer published. */
  gameDate: varchar("game_date", { length: 10 }),
  /** Exact official kickoff timestamp, retained to render completed games in Japan time. */
  kickoffAt: timestamp("kickoff_at"),
  /** First time this game was confirmed FINAL/COMPLETED by the official scoreboard. */
  finalRecordedAt: timestamp("final_recorded_at"),
  gameUrl: varchar("game_url", { length: 1024 }).notNull(),
  /** Individual NFL-published highlights URL, retained only after team/week verification. */
  nflHighlightUrl: varchar("nfl_highlight_url", { length: 1024 }),
  nflHighlightSourceUrl: varchar("nfl_highlight_source_url", { length: 1024 }),
  nflHighlightMatchedAt: timestamp("nfl_highlight_matched_at"),
  /** Number of lead changes, sourced from ESPN game summary for Excite Index. */
  leadChanges: int("lead_changes"),
  /** Number of times tied, sourced from ESPN game summary for Excite Index. */
  timesTied: int("times_tied"),
  sourceUrl: varchar("source_url", { length: 1024 }).notNull(),
  fetchedAt: timestamp("fetched_at").defaultNow().notNull()
}, (table) => [
  uniqueIndex("official_scoreboard_games_external_id_uq").on(table.externalId),
  index("official_scoreboard_games_season_state_idx").on(table.season, table.gameState),
  index("official_scoreboard_games_nfl_highlight_idx").on(table.nflHighlightUrl)
]);
var officialGameStats = mysqlTable("official_game_stats", {
  id: int("id").autoincrement().primaryKey(),
  gameExternalId: varchar("game_external_id", { length: 191 }).notNull(),
  gameUrl: varchar("game_url", { length: 1024 }).notNull(),
  sourceUrl: varchar("source_url", { length: 1024 }).notNull(),
  awayTeamCode: varchar("away_team_code", { length: 3 }).notNull(),
  homeTeamCode: varchar("home_team_code", { length: 3 }).notNull(),
  /** Requested team-comparison and player fact rows only; no source document text is persisted. */
  payload: text("payload").notNull(),
  fetchedAt: timestamp("fetched_at").defaultNow().notNull()
}, (table) => [
  uniqueIndex("official_game_stats_external_uq").on(table.gameExternalId)
]);
var seasonImports = mysqlTable("season_imports", {
  id: int("id").autoincrement().primaryKey(),
  season: int("season").notNull(),
  status: mysqlEnum("status", ["ready", "importing", "failed"]).default("ready").notNull(),
  sourceUrl: text("sourceUrl"),
  gamesImported: int("gamesImported").default(0).notNull(),
  rowsImported: int("rowsImported").default(0).notNull(),
  importedBy: varchar("importedBy", { length: 64 }),
  errorMessage: text("errorMessage"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastReadyAt: timestamp("lastReadyAt")
}, (table) => [uniqueIndex("season_imports_season_unique").on(table.season)]);
var teamWeekStats = mysqlTable("team_week_stats", {
  id: int("id").autoincrement().primaryKey(),
  season: int("season").notNull(),
  team: varchar("team", { length: 3 }).notNull(),
  week: tinyint("week").notNull(),
  games: int("games").default(0).notNull(),
  pointsFor: double("pointsFor").default(0).notNull(),
  pointsAgainst: double("pointsAgainst").default(0).notNull(),
  yardsFor: double("yardsFor").default(0).notNull(),
  yardsAgainst: double("yardsAgainst").default(0).notNull(),
  passYardsFor: double("passYardsFor").default(0).notNull(),
  rushYardsFor: double("rushYardsFor").default(0).notNull(),
  passYardsAgainst: double("passYardsAgainst").default(0).notNull(),
  rushYardsAgainst: double("rushYardsAgainst").default(0).notNull(),
  offenseEpa: double("offenseEpa").default(0).notNull(),
  offenseEpaPlays: int("offenseEpaPlays").default(0).notNull(),
  defenseEpaAllowed: double("defenseEpaAllowed").default(0).notNull(),
  defenseEpaPlays: int("defenseEpaPlays").default(0).notNull(),
  passAttempts: int("passAttempts").default(0).notNull(),
  passCompletions: int("passCompletions").default(0).notNull(),
  passTouchdowns: int("passTouchdowns").default(0).notNull(),
  interceptionsThrown: int("interceptionsThrown").default(0).notNull(),
  sacksAllowed: int("sacksAllowed").default(0).notNull(),
  sacksDefense: int("sacksDefense").default(0).notNull(),
  interceptionsDefense: int("interceptionsDefense").default(0).notNull(),
  turnovers: int("turnovers").default(0).notNull(),
  thirdDownAttempts: int("thirdDownAttempts").default(0).notNull(),
  thirdDownConversions: int("thirdDownConversions").default(0).notNull(),
  opponentThirdDownAttempts: int("opponentThirdDownAttempts").default(0).notNull(),
  opponentThirdDownConversions: int("opponentThirdDownConversions").default(0).notNull(),
  redZoneAttempts: int("redZoneAttempts").default(0).notNull(),
  redZoneTouchdowns: int("redZoneTouchdowns").default(0).notNull(),
  opponentRedZoneAttempts: int("opponentRedZoneAttempts").default(0).notNull(),
  opponentRedZoneTouchdowns: int("opponentRedZoneTouchdowns").default(0).notNull(),
  fieldGoalAttempts: int("fieldGoalAttempts").default(0).notNull(),
  fieldGoalsMade: int("fieldGoalsMade").default(0).notNull(),
  extraPointAttempts: int("extraPointAttempts").default(0).notNull(),
  extraPointsMade: int("extraPointsMade").default(0).notNull(),
  puntAttempts: int("puntAttempts").default(0).notNull(),
  puntsInside20: int("puntsInside20").default(0).notNull(),
  penalties: int("penalties").default(0).notNull(),
  penaltyYards: int("penaltyYards").default(0).notNull(),
  // ★ 新規追加スタッツ集計用カラム ★
  offensePassEpa: double("offensePassEpa").default(0).notNull(),
  offensePassEpaPlays: int("offensePassEpaPlays").default(0).notNull(),
  offenseRushEpa: double("offenseRushEpa").default(0).notNull(),
  offenseRushEpaPlays: int("offenseRushEpaPlays").default(0).notNull(),
  offenseSuccessPlays: int("offenseSuccessPlays").default(0).notNull(),
  offenseTotalPlays: int("offenseTotalPlays").default(0).notNull(),
  giveaways: int("giveaways").default(0).notNull(),
  defensePassEpaAllowed: double("defensePassEpaAllowed").default(0).notNull(),
  defensePassEpaPlays: int("defensePassEpaPlays").default(0).notNull(),
  defenseRushEpaAllowed: double("defenseRushEpaAllowed").default(0).notNull(),
  defenseRushEpaPlays: int("defenseRushEpaPlays").default(0).notNull(),
  defenseSuccessPlays: int("defenseSuccessPlays").default(0).notNull(),
  defenseTotalPlays: int("defenseTotalPlays").default(0).notNull(),
  netPuntYards: double("netPuntYards").default(0).notNull(),
  startYardlineSum: double("startYardlineSum").default(0).notNull(),
  startDriveCount: int("startDriveCount").default(0).notNull(),
  blitzPct: double("blitzPct"),
  missedTackles: int("missedTackles"),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull()
}, (table) => [uniqueIndex("team_week_stats_season_team_week_unique").on(table.season, table.team, table.week)]);
var teamWeekMatchups = mysqlTable("team_week_matchups", {
  id: int("id").autoincrement().primaryKey(),
  season: int("season").notNull(),
  team: varchar("team", { length: 3 }).notNull(),
  week: tinyint("week").notNull(),
  opponent: varchar("opponent", { length: 3 }).notNull(),
  isHome: boolean("isHome").notNull(),
  gameId: varchar("gameId", { length: 32 }).notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull()
}, (table) => [uniqueIndex("team_week_matchups_season_team_week_unique").on(table.season, table.team, table.week)]);
var advancedSupplementImports = mysqlTable("advanced_supplement_imports", {
  id: int("id").autoincrement().primaryKey(),
  season: int("season").notNull(),
  fileName: varchar("fileName", { length: 255 }).notNull(),
  rowsApplied: int("rowsApplied").default(0).notNull(),
  uploadedBy: varchar("uploadedBy", { length: 64 }),
  createdAt: timestamp("createdAt").defaultNow().notNull()
});
var seasonRefreshSchedules = mysqlTable("season_refresh_schedules", {
  id: int("id").autoincrement().primaryKey(),
  season: int("season").notNull(),
  name: varchar("name", { length: 100 }).notNull(),
  cronExpression: varchar("cronExpression", { length: 64 }).notNull(),
  scheduleCronTaskUid: varchar("scheduleCronTaskUid", { length: 65 }),
  isEnabled: boolean("isEnabled").default(false).notNull(),
  lastStatus: mysqlEnum("lastStatus", ["pending_deploy", "ready", "running", "waiting_for_source", "failed"]).default("pending_deploy").notNull(),
  lastRunAt: timestamp("lastRunAt"),
  lastSuccessAt: timestamp("lastSuccessAt"),
  lastError: text("lastError"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull()
}, (table) => [
  uniqueIndex("season_refresh_schedules_season_unique").on(table.season),
  uniqueIndex("season_refresh_schedules_task_uid_unique").on(table.scheduleCronTaskUid)
]);

// server/_core/env.ts
var ENV = {
  appId: process.env.VITE_APP_ID ?? "",
  cookieSecret: process.env.JWT_SECRET ?? "",
  databaseUrl: process.env.DATABASE_URL ?? "",
  oAuthServerUrl: process.env.OAUTH_SERVER_URL ?? "",
  ownerOpenId: process.env.OWNER_OPEN_ID ?? "",
  isProduction: process.env.NODE_ENV === "production",
  forgeApiUrl: process.env.BUILT_IN_FORGE_API_URL ?? "",
  forgeApiKey: process.env.BUILT_IN_FORGE_API_KEY ?? ""
};

// shared/kickoff.ts
var ESTIMATED_KICKOFF_SECONDS = 59;
function isEstimatedKickoff(value) {
  if (value == null) return false;
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.getUTCSeconds() === ESTIMATED_KICKOFF_SECONDS;
}
var ESTIMATED_KICKOFF_SPOILER_LEAD_MS = 4 * 24 * 60 * 60 * 1e3;

// server/officialKickoffs.ts
var WEEK_MS2 = 7 * 24 * 60 * 60 * 1e3;
var SAME_GAME_WINDOW_MS = 8 * 24 * 60 * 60 * 1e3;
function preserveKnownKickoffs(existing, incoming) {
  return incoming.map((item) => {
    if (!isEstimatedKickoff(item.kickoffAt)) return item;
    const known = existing.find(
      (row) => row.opponentCode === item.opponentCode && row.seasonPhase === item.seasonPhase && (row.weekLabel ?? null) === (item.weekLabel ?? null) && !isEstimatedKickoff(row.kickoffAt) && Math.abs(new Date(row.kickoffAt).getTime() - item.kickoffAt.getTime()) <= SAME_GAME_WINDOW_MS
    );
    return known ? { ...item, kickoffAt: new Date(known.kickoffAt), externalId: known.externalId } : item;
  });
}
var ESPN_TEAM_CODES = { WSH: "WAS" };
function kickoffPairKey(firstTeam, secondTeam) {
  return [firstTeam, secondTeam].sort().join("-");
}
function parseEspnKickoffs(data) {
  const kickoffs = /* @__PURE__ */ new Map();
  const events = data?.events ?? [];
  for (const event of events) {
    const competition = event?.competitions?.[0];
    if (!competition || competition.timeValid === false) continue;
    const codes = (competition.competitors ?? []).map((c) => c?.team?.abbreviation).filter(Boolean).map((code) => ESPN_TEAM_CODES[code] ?? code);
    const date = new Date(event.date ?? competition.date);
    if (codes.length !== 2 || Number.isNaN(date.getTime())) continue;
    kickoffs.set(kickoffPairKey(codes[0], codes[1]), date);
  }
  return kickoffs;
}
async function fetchEspnWeekKickoffs() {
  try {
    const res = await fetch("https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard", { signal: AbortSignal.timeout(15e3) });
    if (!res.ok) return /* @__PURE__ */ new Map();
    return parseEspnKickoffs(await res.json());
  } catch {
    return /* @__PURE__ */ new Map();
  }
}
function planKickoffRepairs(rows, kickoffs) {
  return rows.flatMap((row) => {
    if (!isEstimatedKickoff(row.kickoffAt)) return [];
    const kickoffAt = kickoffs.get(kickoffPairKey(row.teamCode, row.opponentCode));
    if (!kickoffAt || Math.abs(kickoffAt.getTime() - new Date(row.kickoffAt).getTime()) > WEEK_MS2) return [];
    return [{ id: row.id, kickoffAt }];
  });
}

// server/db.ts
var _db = null;
async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      _db = drizzle(process.env.DATABASE_URL);
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
    }
  }
  return _db;
}
async function upsertUser(user) {
  if (!user.openId) {
    throw new Error("User openId is required for upsert");
  }
  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot upsert user: database not available");
    return;
  }
  try {
    const values = {
      openId: user.openId
    };
    const updateSet = {};
    const textFields = ["name", "email", "loginMethod"];
    const assignNullable = (field3) => {
      const value = user[field3];
      if (value === void 0) return;
      const normalized = value ?? null;
      values[field3] = normalized;
      updateSet[field3] = normalized;
    };
    textFields.forEach(assignNullable);
    if (user.lastSignedIn !== void 0) {
      values.lastSignedIn = user.lastSignedIn;
      updateSet.lastSignedIn = user.lastSignedIn;
    }
    if (user.role !== void 0) {
      values.role = user.role;
      updateSet.role = user.role;
    } else if (user.openId === ENV.ownerOpenId) {
      values.role = "admin";
      updateSet.role = "admin";
    }
    if (!values.lastSignedIn) {
      values.lastSignedIn = /* @__PURE__ */ new Date();
    }
    if (Object.keys(updateSet).length === 0) {
      updateSet.lastSignedIn = /* @__PURE__ */ new Date();
    }
    await db.insert(users).values(values).onDuplicateKeyUpdate({
      set: updateSet
    });
  } catch (error) {
    console.error("[Database] Failed to upsert user:", error);
    throw error;
  }
}
async function getUserByOpenId(openId) {
  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot get user: database not available");
    return void 0;
  }
  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);
  return result.length > 0 ? result[0] : void 0;
}
async function getOfficialFeedItems(teamCode) {
  const db = await getDb();
  if (!db) return [];
  return db.select({
    id: officialFeedItems.id,
    title: officialFeedItems.title,
    summary: officialFeedItems.summary,
    sourceUrl: officialFeedItems.sourceUrl,
    sourceName: officialFeedItems.sourceName,
    sourceKind: officialFeedItems.sourceKind,
    category: officialFeedItems.category,
    publishedAt: officialFeedItems.publishedAt,
    fetchedAt: officialFeedItems.fetchedAt
  }).from(officialFeedItems).where(eq(officialFeedItems.teamCode, teamCode)).orderBy(
    desc(officialFeedItems.publishedAt),
    sql`case when ${officialFeedItems.sourceKind} = 'team_official' then 0 when ${officialFeedItems.sourceKind} = 'nfl_official' then 1 when ${officialFeedItems.sourceKind} = 'pft' then 2 else 3 end`
  ).limit(80);
}
async function getOfficialFeedItemById(id) {
  const db = await getDb();
  if (!db) return void 0;
  return (await db.select().from(officialFeedItems).where(eq(officialFeedItems.id, id)).limit(1))[0];
}
async function saveOfficialFeedJapaneseSummary(id, japaneseSummary) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available for Japanese summary cache");
  await db.update(officialFeedItems).set({ japaneseSummary, japaneseSummaryFetchedAt: /* @__PURE__ */ new Date() }).where(eq(officialFeedItems.id, id));
}
async function saveOfficialFeedEnglishSummary(id, englishSummary) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available for English summary cache");
  await db.update(officialFeedItems).set({ englishSummary, englishSummaryFetchedAt: /* @__PURE__ */ new Date() }).where(eq(officialFeedItems.id, id));
}
async function replaceOfficialInjuriesAllTeams(items) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  await db.delete(officialFeedItems).where(eq(officialFeedItems.category, "injury"));
  if (items.length > 0) {
    for (const item of items) {
      await db.insert(officialFeedItems).values(item).onDuplicateKeyUpdate({
        set: {
          title: item.title,
          summary: item.summary,
          publishedAt: item.publishedAt,
          fetchedAt: item.fetchedAt
        }
      });
    }
  }
}
async function upsertOfficialFeedItems(items) {
  if (items.length === 0) return;
  const db = await getDb();
  if (!db) throw new Error("Database is not available for official feed cache");
  for (const item of items) {
    await db.delete(officialFeedItems).where(and(
      eq(officialFeedItems.teamCode, item.teamCode),
      eq(officialFeedItems.sourceUrl, item.sourceUrl),
      ne(officialFeedItems.externalId, item.externalId)
    ));
    await db.insert(officialFeedItems).values(item).onDuplicateKeyUpdate({
      set: {
        title: item.title,
        summary: item.summary,
        category: item.category,
        publishedAt: item.publishedAt,
        fetchedAt: item.fetchedAt
      }
    });
  }
}
async function upsertOfficialGames(items) {
  if (items.length === 0) return;
  const db = await getDb();
  if (!db) throw new Error("Database is not available for official schedule cache");
  for (const item of items) {
    await db.insert(officialGames).values(item).onDuplicateKeyUpdate({
      set: { opponentCode: item.opponentCode, homeAway: item.homeAway, seasonPhase: item.seasonPhase, weekLabel: item.weekLabel, kickoffAt: item.kickoffAt, venue: item.venue, broadcast: item.broadcast, sourceUrl: item.sourceUrl, fetchedAt: item.fetchedAt }
    });
  }
}
async function repairEstimatedOfficialGameKickoffs(kickoffs, now = /* @__PURE__ */ new Date()) {
  if (!kickoffs.size) return 0;
  const db = await getDb();
  if (!db) return 0;
  const windowMs = 8 * 24 * 60 * 60 * 1e3;
  const rows = await db.select({ id: officialGames.id, teamCode: officialGames.teamCode, opponentCode: officialGames.opponentCode, kickoffAt: officialGames.kickoffAt }).from(officialGames).where(and(gte(officialGames.kickoffAt, new Date(now.getTime() - windowMs)), lt(officialGames.kickoffAt, new Date(now.getTime() + windowMs))));
  const repairs = planKickoffRepairs(rows, kickoffs);
  for (const repair of repairs) await db.update(officialGames).set({ kickoffAt: repair.kickoffAt }).where(eq(officialGames.id, repair.id));
  return repairs.length;
}
async function replaceOfficialGamesForTeam(teamCode, items) {
  if (items.length === 0) return;
  const db = await getDb();
  if (!db) throw new Error("Database is not available for official schedule cache");
  const existingGames = await db.select().from(officialGames).where(eq(officialGames.teamCode, teamCode));
  items = preserveKnownKickoffs(existingGames, items);
  const daznByExternalId = new Map(existingGames.map((game) => [game.externalId, game]));
  const incomingExternalIds = new Set(items.map((item) => item.externalId));
  const preservedTodayGames = existingGames.filter((game) => !incomingExternalIds.has(game.externalId) && isSameJstCalendarDay(game.kickoffAt, /* @__PURE__ */ new Date())).map(({ id: _id, ...game }) => game);
  await db.delete(officialGames).where(eq(officialGames.teamCode, teamCode));
  await upsertOfficialGames([
    ...items.map((item) => {
      const existing = daznByExternalId.get(item.externalId);
      return {
        ...item,
        daznUrl: existing?.daznUrl ?? item.daznUrl,
        daznSourceUrl: existing?.daznSourceUrl ?? item.daznSourceUrl,
        daznMatchedAt: existing?.daznMatchedAt ?? item.daznMatchedAt
      };
    }),
    ...preservedTodayGames
  ]);
}
function isSameJstCalendarDay(left, right) {
  const formatter = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" });
  return formatter.format(left) === formatter.format(right);
}
function shouldCreateScoreboardCalendarFallback(score, hasScheduleRow, now) {
  if (hasScheduleRow) return false;
  if (!isOfficialFinal(score)) return true;
  return isSameJstCalendarDay(score.kickoffAt ?? score.fetchedAt, now);
}
async function upsertOfficialRosterEntries(items) {
  if (items.length === 0) return;
  const db = await getDb();
  if (!db) throw new Error("Database is not available for official roster cache");
  for (const item of items) {
    await db.insert(officialRosterEntries).values(item).onDuplicateKeyUpdate({
      set: { jerseyNumber: item.jerseyNumber, position: item.position, rosterStatus: item.rosterStatus, fetchedAt: item.fetchedAt }
    });
  }
}
async function replaceOfficialRosterEntriesForTeam(teamCode, items) {
  if (items.length === 0) return;
  const db = await getDb();
  if (!db) throw new Error("Database is not available for official roster cache");
  await db.delete(officialRosterEntries).where(eq(officialRosterEntries.teamCode, teamCode));
  await upsertOfficialRosterEntries(items);
}
async function getOfficialRosterEntriesForPftMatching() {
  const db = await getDb();
  if (!db) return [];
  return db.select({ teamCode: officialRosterEntries.teamCode, playerName: officialRosterEntries.playerName }).from(officialRosterEntries).limit(4e3);
}
async function getPftAvailabilityInsightsForValidation() {
  const db = await getDb();
  if (!db) return [];
  return db.select({ id: externalAvailabilityInsights.id, teamCode: externalAvailabilityInsights.teamCode, headline: externalAvailabilityInsights.headline }).from(externalAvailabilityInsights);
}
async function deleteExternalAvailabilityInsights(ids) {
  if (!ids.length) return;
  const db = await getDb();
  if (!db) throw new Error("Database is not available for PFT availability cache");
  for (const id of ids) await db.delete(externalAvailabilityInsights).where(eq(externalAvailabilityInsights.id, id));
}
async function upsertExternalAvailabilityInsights(items) {
  if (!items.length) return;
  const db = await getDb();
  if (!db) throw new Error("Database is not available for PFT availability cache");
  for (const item of items) {
    await db.insert(externalAvailabilityInsights).values(item).onDuplicateKeyUpdate({
      set: { statusLabel: item.statusLabel, headline: item.headline, publishedAt: item.publishedAt, fetchedAt: item.fetchedAt }
    });
  }
}
async function replaceExternalAvailabilityInsightsForSources(sourceUrls, items) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available for PFT availability cache");
  for (const sourceUrl of Array.from(new Set(sourceUrls))) {
    await db.delete(externalAvailabilityInsights).where(eq(externalAvailabilityInsights.sourceUrl, sourceUrl));
  }
  await upsertExternalAvailabilityInsights(items);
}
async function getOfficialTeamSnapshot(teamCode, skipGameUrl, forceLastGame = false, dbOverride, includeRoster = true) {
  const db = dbOverride ?? await getDb();
  if (!db) return { nextGame: void 0, roster: [], rosterCounts: [], injuries: [], news: [], sources: { schedule: null, roster: null, injury: null }, lastUpdatedAt: void 0 };
  const now = /* @__PURE__ */ new Date();
  const activeWindowStart = new Date(now.getTime() - 6 * 60 * 60 * 1e3);
  const officialInjuryWindowStart = new Date(now.getTime() - 45 * 24 * 60 * 60 * 1e3);
  const rosterMoveWindowStart = new Date(now.getTime() - 21 * 24 * 60 * 60 * 1e3);
  const externalInsightWindowStart = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1e3);
  const [activeGameRows, recentlyFinishedGames, scheduledGameRows, completedScoreboardRows, roster, injuryRows, rosterMoveRows, newsRows, externalInsights, inactiveAnnouncements] = await Promise.all([
    db.select().from(officialGames).where(and(eq(officialGames.teamCode, teamCode), gte(officialGames.kickoffAt, activeWindowStart), lt(officialGames.kickoffAt, now))).orderBy(desc(officialGames.kickoffAt)).limit(1),
    db.select().from(officialGames).where(and(eq(officialGames.teamCode, teamCode), lt(officialGames.kickoffAt, now))).orderBy(desc(officialGames.kickoffAt)).limit(4),
    db.select().from(officialGames).where(and(eq(officialGames.teamCode, teamCode), gt(officialGames.kickoffAt, now))).orderBy(asc(officialGames.kickoffAt)).limit(6),
    db.select({ externalId: officialScoreboardGames.externalId, seasonPhase: officialScoreboardGames.seasonPhase, weekLabel: officialScoreboardGames.weekLabel, awayTeamCode: officialScoreboardGames.awayTeamCode, homeTeamCode: officialScoreboardGames.homeTeamCode, awayScore: officialScoreboardGames.awayScore, homeScore: officialScoreboardGames.homeScore, gameState: officialScoreboardGames.gameState, gameDate: officialScoreboardGames.gameDate, kickoffAt: officialScoreboardGames.kickoffAt, finalRecordedAt: officialScoreboardGames.finalRecordedAt, gameUrl: officialScoreboardGames.gameUrl, nflHighlightUrl: officialScoreboardGames.nflHighlightUrl, fetchedAt: officialScoreboardGames.fetchedAt }).from(officialScoreboardGames).orderBy(desc(officialScoreboardGames.finalRecordedAt), desc(officialScoreboardGames.fetchedAt)).limit(80),
    includeRoster ? db.select({ id: officialRosterEntries.id, playerName: officialRosterEntries.playerName, jerseyNumber: officialRosterEntries.jerseyNumber, position: officialRosterEntries.position, rosterStatus: officialRosterEntries.rosterStatus, sourceUrl: officialRosterEntries.sourceUrl, fetchedAt: officialRosterEntries.fetchedAt }).from(officialRosterEntries).where(eq(officialRosterEntries.teamCode, teamCode)).orderBy(asc(officialRosterEntries.rosterStatus), asc(officialRosterEntries.position), asc(officialRosterEntries.playerName)).limit(160) : Promise.resolve([]),
    db.select({ id: officialFeedItems.id, title: officialFeedItems.title, sourceName: officialFeedItems.sourceName, sourceKind: officialFeedItems.sourceKind, sourceUrl: officialFeedItems.sourceUrl, publishedAt: officialFeedItems.publishedAt, category: officialFeedItems.category, fetchedAt: officialFeedItems.fetchedAt }).from(officialFeedItems).where(and(eq(officialFeedItems.teamCode, teamCode), eq(officialFeedItems.category, "injury"), gte(officialFeedItems.publishedAt, officialInjuryWindowStart))).orderBy(sql`case when ${officialFeedItems.sourceKind} = 'team_official' then 0 else 1 end`, desc(officialFeedItems.publishedAt)).limit(24),
    db.select({ id: officialFeedItems.id, title: officialFeedItems.title, sourceName: officialFeedItems.sourceName, sourceKind: officialFeedItems.sourceKind, sourceUrl: officialFeedItems.sourceUrl, publishedAt: officialFeedItems.publishedAt, category: officialFeedItems.category, fetchedAt: officialFeedItems.fetchedAt }).from(officialFeedItems).where(and(eq(officialFeedItems.teamCode, teamCode), eq(officialFeedItems.category, "transaction"), gte(officialFeedItems.publishedAt, rosterMoveWindowStart))).orderBy(sql`case when ${officialFeedItems.sourceKind} = 'team_official' then 0 else 1 end`, desc(officialFeedItems.publishedAt)).limit(24),
    db.select({ id: officialFeedItems.id, title: officialFeedItems.title, summary: officialFeedItems.summary, sourceName: officialFeedItems.sourceName, sourceKind: officialFeedItems.sourceKind, sourceUrl: officialFeedItems.sourceUrl, publishedAt: officialFeedItems.publishedAt, fetchedAt: officialFeedItems.fetchedAt }).from(officialFeedItems).where(and(eq(officialFeedItems.teamCode, teamCode), eq(officialFeedItems.category, "news"))).orderBy(sql`case when ${officialFeedItems.sourceKind} = 'team_official' then 0 else 1 end`, desc(officialFeedItems.publishedAt)).limit(24),
    db.select({ id: externalAvailabilityInsights.id, playerName: externalAvailabilityInsights.playerName, statusLabel: externalAvailabilityInsights.statusLabel, headline: externalAvailabilityInsights.headline, sourceName: externalAvailabilityInsights.sourceName, sourceUrl: externalAvailabilityInsights.sourceUrl, publishedAt: externalAvailabilityInsights.publishedAt, fetchedAt: externalAvailabilityInsights.fetchedAt }).from(externalAvailabilityInsights).where(and(eq(externalAvailabilityInsights.teamCode, teamCode), gte(externalAvailabilityInsights.publishedAt, externalInsightWindowStart))).orderBy(desc(externalAvailabilityInsights.publishedAt)).limit(3),
    db.select({
      title: officialFeedItems.title,
      summary: officialFeedItems.summary,
      sourceUrl: officialFeedItems.sourceUrl,
      publishedAt: officialFeedItems.publishedAt
    }).from(officialFeedItems).where(and(
      eq(officialFeedItems.teamCode, teamCode),
      eq(officialFeedItems.category, "injury")
    )).orderBy(desc(officialFeedItems.publishedAt)).limit(1)
  ]);
  const injuries = dedupeOfficialFeedItems(injuryRows, 3);
  const rosterMoves = dedupeOfficialFeedItems(rosterMoveRows, 3);
  const injuryArticleKeys = new Set(injuries.map((item) => `${item.sourceUrl}|${item.title}`));
  const news = dedupeOfficialFeedItems(newsRows).filter((item) => !injuryArticleKeys.has(`${item.sourceUrl}|${item.title}`)).slice(0, 2);
  const activeGame = activeGameRows[0];
  const isGameCompleted = (game) => {
    return completedScoreboardRows.some((score) => {
      if (!isOfficialFinal(score)) return false;
      const isTeamMatch = score.awayTeamCode === teamCode && score.homeTeamCode === game.opponentCode || score.homeTeamCode === teamCode && score.awayTeamCode === game.opponentCode;
      if (!isTeamMatch) return false;
      if (score.weekLabel && game.weekLabel) {
        const sWeek = score.weekLabel.toLowerCase().replace(/[^a-z0-9]/g, "");
        const gWeek = game.weekLabel.toLowerCase().replace(/[^a-z0-9]/g, "");
        if (sWeek === gWeek) return true;
      }
      const scoreTime = score.kickoffAt ? score.kickoffAt.getTime() : score.gameDate ? new Date(score.gameDate).getTime() : 0;
      const gameTime = game.kickoffAt ? game.kickoffAt.getTime() : 0;
      if (scoreTime && gameTime && Math.abs(scoreTime - gameTime) < 5 * 24 * 60 * 60 * 1e3) {
        return true;
      }
      return false;
    });
  };
  const scheduledGame = scheduledGameRows.find((game) => !isGameCompleted(game)) ?? scheduledGameRows[0];
  const scoreFor = async (game) => {
    if (!game) return void 0;
    const scoreboard = await db.select().from(officialScoreboardGames).where(and(eq(officialScoreboardGames.awayTeamCode, game.homeAway === "away" ? teamCode : game.opponentCode), eq(officialScoreboardGames.homeTeamCode, game.homeAway === "away" ? game.opponentCode : teamCode))).orderBy(desc(officialScoreboardGames.fetchedAt)).limit(8);
    const score = findOfficialScoreForGame(scoreboard, game);
    return { ...attachOfficialScore(game, score ? [score] : []), gameDate: score?.gameDate ?? null, finishedAt: score?.finalRecordedAt ?? null };
  };
  const [activeWithScore, scheduledWithScore, ...recentWithScores] = await Promise.all([scoreFor(activeGame), scoreFor(scheduledGame), ...recentlyFinishedGames.map(scoreFor)]);
  const completedScoreboardGames = completedScoreboardRows.filter((score) => (score.awayTeamCode === teamCode || score.homeTeamCode === teamCode) && isOfficialFinal(score));
  const activeScoreboardCandidates = completedScoreboardRows.filter((score) => (score.awayTeamCode === teamCode || score.homeTeamCode === teamCode) && !isOfficialFinal(score)).map((score) => ({
    externalId: `scoreboard:${score.externalId}`,
    teamCode,
    opponentCode: score.homeTeamCode === teamCode ? score.awayTeamCode : score.homeTeamCode,
    homeAway: score.homeTeamCode === teamCode ? "home" : "away",
    seasonPhase: score.seasonPhase,
    weekLabel: score.weekLabel,
    kickoffAt: score.kickoffAt ?? score.fetchedAt,
    kickoffAtEstimated: !score.kickoffAt,
    gameDate: score.gameDate,
    venue: null,
    broadcast: null,
    sourceUrl: score.gameUrl,
    daznUrl: null,
    daznSourceUrl: null,
    daznMatchedAt: null,
    nflHighlightUrl: score.nflHighlightUrl,
    fetchedAt: score.fetchedAt,
    gameState: score.gameState,
    awayScore: score.awayScore,
    homeScore: score.homeScore,
    finishedAt: null
  })).sort((left, right) => right.fetchedAt.getTime() - left.fetchedAt.getTime());
  const scoreboardCompletedCandidates = completedScoreboardGames.map((score) => ({
    externalId: `scoreboard:${score.externalId}`,
    teamCode,
    opponentCode: score.homeTeamCode === teamCode ? score.awayTeamCode : score.homeTeamCode,
    homeAway: score.homeTeamCode === teamCode ? "home" : "away",
    seasonPhase: score.seasonPhase,
    weekLabel: score.weekLabel,
    kickoffAt: score.kickoffAt ?? (score.gameDate ? /* @__PURE__ */ new Date(`${score.gameDate}T12:00:00.000Z`) : score.fetchedAt),
    gameDate: score.gameDate,
    venue: null,
    broadcast: null,
    sourceUrl: score.gameUrl,
    daznUrl: null,
    daznSourceUrl: null,
    daznMatchedAt: null,
    nflHighlightUrl: score.nflHighlightUrl,
    fetchedAt: score.fetchedAt,
    gameState: score.gameState,
    awayScore: score.awayScore,
    homeScore: score.homeScore,
    finishedAt: score.finalRecordedAt ?? score.fetchedAt
  }));
  const completedScheduleCandidates = recentWithScores.filter((game) => Boolean(game) && isOfficialFinal(game));
  const latestCompletedGame = [...completedScheduleCandidates, ...scoreboardCompletedCandidates].sort((left, right) => right.kickoffAt.getTime() - left.kickoffAt.getTime())[0];
  const canRestoreLastGame = Boolean(latestCompletedGame && isWithinJstReplayWindow(latestCompletedGame, now));
  const nextGame = activeScoreboardCandidates[0] ?? selectGameTicketGame({
    now,
    activeGame: activeWithScore,
    latestCompletedGame,
    scheduledGame: scheduledWithScore,
    skipReplayWindow: Boolean(skipGameUrl && (latestCompletedGame?.sourceUrl === skipGameUrl || latestCompletedGame?.sourceUrl && skipGameUrl.includes(latestCompletedGame.sourceUrl))),
    forceLastGame
  });
  const isLiveOrActive = Boolean(
    activeWithScore && !isOfficialFinal(activeWithScore) || activeScoreboardCandidates.some((score) => !isOfficialFinal(score))
  );
  const rawByeWeek = !isLiveOrActive ? getRegularSeasonByeWeek({
    now,
    scheduledGame: scheduledWithScore,
    latestCompletedGame,
    activeGame: activeWithScore
  }) : void 0;
  const rosterCounts = Array.from(roster.reduce((counts, entry) => {
    counts.set(entry.rosterStatus, (counts.get(entry.rosterStatus) ?? 0) + 1);
    return counts;
  }, /* @__PURE__ */ new Map()).entries()).map(([status, count]) => ({ status, count }));
  const lastUpdatedAt = [nextGame?.fetchedAt, ...roster.map((entry) => entry.fetchedAt), ...injuries.map((entry) => entry.fetchedAt), ...rosterMoves.map((entry) => entry.fetchedAt), ...externalInsights.map((entry) => entry.fetchedAt)].filter((value) => Boolean(value)).sort((a, b) => b.getTime() - a.getTime())[0];
  const gameDayStatus = nextGame ? {
    opponentCode: nextGame.opponentCode,
    homeAway: nextGame.homeAway,
    weekLabel: nextGame.weekLabel,
    kickoffAt: nextGame.kickoffAt,
    kickoffAtEstimated: "kickoffAtEstimated" in nextGame ? nextGame.kickoffAtEstimated ?? false : false,
    gameState: nextGame.gameState,
    awayScore: nextGame.awayScore,
    homeScore: nextGame.homeScore,
    finishedAt: "finishedAt" in nextGame ? nextGame.finishedAt ?? null : null,
    gameDate: "gameDate" in nextGame ? nextGame.gameDate ?? null : null,
    sourceUrl: nextGame.sourceUrl,
    fetchedAt: nextGame.fetchedAt
  } : void 0;
  const byeWeek = gameDayStatus && !isOfficialFinal(gameDayStatus) ? void 0 : rawByeWeek;
  const inactiveReport = buildSnapshotInactiveReport(inactiveAnnouncements);
  return { nextGame, gameDayStatus, canRestoreLastGame, byeWeek, roster, rosterCounts, injuries, rosterMoves, news, externalInsights, inactiveReport, sources: { schedule: nextGame?.sourceUrl ?? null, roster: roster[0]?.sourceUrl ?? null, injury: injuries[0]?.sourceUrl ?? null, moves: rosterMoves[0]?.sourceUrl ?? null, gameDay: nextGame?.sourceUrl ?? null }, lastUpdatedAt };
}
function buildSnapshotInactiveReport(announcements) {
  const announcement = announcements[0];
  if (!announcement || !announcement.summary) return null;
  return {
    title: announcement.title,
    summary: announcement.summary,
    sourceUrl: announcement.sourceUrl,
    publishedAt: announcement.publishedAt
  };
}
async function hasOfficialScorePulseWindow(now = /* @__PURE__ */ new Date()) {
  const db = await getDb();
  if (!db) return false;
  const jst = new Date(now.getTime() + 9 * 60 * 60 * 1e3);
  const japanDayStart = new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate()) - 9 * 60 * 60 * 1e3);
  const windowStart = new Date(japanDayStart.getTime() - 12 * 60 * 60 * 1e3);
  const windowEnd = new Date(japanDayStart.getTime() + 30 * 60 * 60 * 1e3);
  const games = await db.select({ id: officialGames.id }).from(officialGames).where(and(gte(officialGames.kickoffAt, windowStart), lt(officialGames.kickoffAt, windowEnd))).limit(1);
  return games.length > 0;
}
async function upsertOfficialStandings(items) {
  if (!items.length) return;
  const db = await getDb();
  if (!db) throw new Error("Database is not available for standings cache");
  for (const item of items) await db.insert(officialStandings).values(item).onDuplicateKeyUpdate({ set: { wins: item.wins, losses: item.losses, ties: item.ties, pct: item.pct, pointsFor: item.pointsFor, pointsAgainst: item.pointsAgainst, sourceUrl: item.sourceUrl, fetchedAt: item.fetchedAt } });
}
async function replaceOfficialScoreboardGames(season, items) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available for official scoreboard cache");
  const existingLinks = await db.select({
    externalId: officialScoreboardGames.externalId,
    gameDate: officialScoreboardGames.gameDate,
    kickoffAt: officialScoreboardGames.kickoffAt,
    nflHighlightUrl: officialScoreboardGames.nflHighlightUrl,
    nflHighlightSourceUrl: officialScoreboardGames.nflHighlightSourceUrl,
    nflHighlightMatchedAt: officialScoreboardGames.nflHighlightMatchedAt,
    finalRecordedAt: officialScoreboardGames.finalRecordedAt,
    leadChanges: officialScoreboardGames.leadChanges,
    timesTied: officialScoreboardGames.timesTied
  }).from(officialScoreboardGames).where(eq(officialScoreboardGames.season, season));
  const existingByExternalId = new Map(existingLinks.map((link) => [link.externalId, link]));
  if (!items.length) return;
  for (const item of items) {
    const existing = existingByExternalId.get(item.externalId);
    const finalRecordedAt = isOfficialFinal(item) ? existing?.finalRecordedAt ?? item.fetchedAt : null;
    const gameDate = item.gameDate ?? existing?.gameDate ?? null;
    const kickoffAt = item.kickoffAt ?? existing?.kickoffAt ?? null;
    const leadChanges = item.leadChanges ?? existing?.leadChanges ?? null;
    const timesTied = item.timesTied ?? existing?.timesTied ?? null;
    await db.insert(officialScoreboardGames).values({
      ...item,
      ...existing ?? {},
      gameDate,
      kickoffAt,
      finalRecordedAt,
      leadChanges,
      timesTied
    }).onDuplicateKeyUpdate({
      set: {
        awayScore: item.awayScore,
        homeScore: item.homeScore,
        gameState: item.gameState,
        leadChanges,
        timesTied,
        gameDate,
        kickoffAt,
        finalRecordedAt,
        sourceUrl: item.sourceUrl,
        fetchedAt: item.fetchedAt
      }
    });
  }
}
async function getOfficialScoreboardKickoffTimes(season, externalIds) {
  if (!externalIds.length) return /* @__PURE__ */ new Map();
  const db = await getDb();
  if (!db) return /* @__PURE__ */ new Map();
  const rows = await db.select({ externalId: officialScoreboardGames.externalId, kickoffAt: officialScoreboardGames.kickoffAt }).from(officialScoreboardGames).where(and(eq(officialScoreboardGames.season, season), inArray(officialScoreboardGames.externalId, externalIds)));
  return new Map(rows.flatMap((row) => row.kickoffAt ? [[row.externalId, row.kickoffAt]] : []));
}
async function getOfficialScoreboardGamesForHighlightMatching(force = false) {
  const db = await getDb();
  if (!db) return [];
  const games = await db.select().from(officialScoreboardGames);
  const finishedGames = games.filter(
    (game) => (game.gameState ?? "").toUpperCase().startsWith("FINAL")
  );
  if (force) return finishedGames;
  return finishedGames.filter((game) => !game.nflHighlightUrl || !game.nflHighlightUrl.includes("watch?v="));
}
async function upsertOfficialScoreboardHighlights(links) {
  if (!links.length) return;
  const db = await getDb();
  if (!db) throw new Error("Database is not available for NFL official highlight cache");
  const matchedAt = /* @__PURE__ */ new Date();
  for (const link of links) await db.update(officialScoreboardGames).set({ nflHighlightUrl: link.nflHighlightUrl, nflHighlightSourceUrl: link.sourceUrl, nflHighlightMatchedAt: matchedAt }).where(eq(officialScoreboardGames.externalId, link.externalId));
}
async function getOfficialGameStatsCache(gameExternalId) {
  const db = await getDb();
  if (!db) return void 0;
  return (await db.select().from(officialGameStats).where(eq(officialGameStats.gameExternalId, gameExternalId)).limit(1))[0];
}
async function saveOfficialGameStats(item) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available for official game stats cache");
  await db.insert(officialGameStats).values(item).onDuplicateKeyUpdate({
    set: { gameUrl: item.gameUrl, sourceUrl: item.sourceUrl, awayTeamCode: item.awayTeamCode, homeTeamCode: item.homeTeamCode, payload: item.payload, fetchedAt: item.fetchedAt }
  });
}
async function getOfficialScoreboardGameByUrl(gameUrl) {
  const db = await getDb();
  if (!db) return void 0;
  return (await db.select().from(officialScoreboardGames).where(eq(officialScoreboardGames.gameUrl, gameUrl)).limit(1))[0];
}
async function getOfficialLeagueDashboardSummary() {
  const db = await getDb();
  if (!db) return { standings: [], results: [], lastUpdatedAt: void 0 };
  const [standings, rawResults, games] = await Promise.all([
    db.select({ teamCode: officialStandings.teamCode, wins: officialStandings.wins, losses: officialStandings.losses, ties: officialStandings.ties, pct: officialStandings.pct, pointsFor: officialStandings.pointsFor, pointsAgainst: officialStandings.pointsAgainst, sourceUrl: officialStandings.sourceUrl, fetchedAt: officialStandings.fetchedAt }).from(officialStandings).orderBy(desc(officialStandings.pct), desc(officialStandings.wins), asc(officialStandings.losses)),
    db.select({ id: officialScoreboardGames.id, weekLabel: officialScoreboardGames.weekLabel, awayTeamCode: officialScoreboardGames.awayTeamCode, homeTeamCode: officialScoreboardGames.homeTeamCode, awayScore: officialScoreboardGames.awayScore, homeScore: officialScoreboardGames.homeScore, gameState: officialScoreboardGames.gameState, gameDate: officialScoreboardGames.gameDate, kickoffAt: officialScoreboardGames.kickoffAt, gameUrl: officialScoreboardGames.gameUrl, nflHighlightUrl: officialScoreboardGames.nflHighlightUrl, sourceUrl: officialScoreboardGames.sourceUrl, fetchedAt: officialScoreboardGames.fetchedAt }).from(officialScoreboardGames).orderBy(desc(officialScoreboardGames.gameDate), desc(officialScoreboardGames.fetchedAt)),
    db.select({ teamCode: officialGames.teamCode, opponentCode: officialGames.opponentCode, weekLabel: officialGames.weekLabel, kickoffAt: officialGames.kickoffAt, venue: officialGames.venue, daznUrl: officialGames.daznUrl }).from(officialGames)
  ]);
  const relatedGame = (awayTeamCode, homeTeamCode, weekLabel) => games.find((game) => findOfficialScoreForGame([{ awayTeamCode, homeTeamCode, weekLabel, gameState: "", awayScore: null, homeScore: null }], game));
  const results = rawResults.map((result) => {
    const scheduleGame = relatedGame(result.awayTeamCode, result.homeTeamCode, result.weekLabel);
    return { ...result, kickoffAt: result.kickoffAt ?? scheduleGame?.kickoffAt ?? null, venue: scheduleGame?.venue ?? null, daznUrl: scheduleGame?.daznUrl ?? null };
  });
  const lastUpdatedAt = [standings[0]?.fetchedAt, results[0]?.fetchedAt].filter((value) => Boolean(value)).sort((a, b) => b.getTime() - a.getTime())[0];
  return { standings, results, lastUpdatedAt };
}
async function getOfficialLatestResult(teamCode) {
  const db = await getDb();
  if (!db) return { results: [], lastUpdatedAt: void 0 };
  const normalizedTeamCode = teamCode.toUpperCase();
  const [rawResults, games] = await Promise.all([
    db.select({ id: officialScoreboardGames.id, weekLabel: officialScoreboardGames.weekLabel, awayTeamCode: officialScoreboardGames.awayTeamCode, homeTeamCode: officialScoreboardGames.homeTeamCode, awayScore: officialScoreboardGames.awayScore, homeScore: officialScoreboardGames.homeScore, gameState: officialScoreboardGames.gameState, gameDate: officialScoreboardGames.gameDate, kickoffAt: officialScoreboardGames.kickoffAt, gameUrl: officialScoreboardGames.gameUrl, nflHighlightUrl: officialScoreboardGames.nflHighlightUrl, sourceUrl: officialScoreboardGames.sourceUrl, fetchedAt: officialScoreboardGames.fetchedAt }).from(officialScoreboardGames).where(or(eq(officialScoreboardGames.awayTeamCode, normalizedTeamCode), eq(officialScoreboardGames.homeTeamCode, normalizedTeamCode))).orderBy(desc(officialScoreboardGames.gameDate), desc(officialScoreboardGames.fetchedAt)).limit(1),
    db.select({ teamCode: officialGames.teamCode, opponentCode: officialGames.opponentCode, weekLabel: officialGames.weekLabel, kickoffAt: officialGames.kickoffAt, venue: officialGames.venue, daznUrl: officialGames.daznUrl }).from(officialGames).where(eq(officialGames.teamCode, normalizedTeamCode))
  ]);
  const relatedGame = (awayTeamCode, homeTeamCode, weekLabel) => games.find((game) => findOfficialScoreForGame([{ awayTeamCode, homeTeamCode, weekLabel, gameState: "", awayScore: null, homeScore: null }], game));
  const results = rawResults.map((result) => {
    const scheduleGame = relatedGame(result.awayTeamCode, result.homeTeamCode, result.weekLabel);
    return { ...result, kickoffAt: result.kickoffAt ?? scheduleGame?.kickoffAt ?? null, venue: scheduleGame?.venue ?? null, daznUrl: scheduleGame?.daznUrl ?? null };
  });
  const lastUpdatedAt = results.map((result) => result.fetchedAt).sort((left, right) => right.getTime() - left.getTime())[0];
  return { results, lastUpdatedAt };
}
async function getOfficialLeagueCalendar(teamCode) {
  const db = await getDb();
  if (!db) return { calendar: [], lastUpdatedAt: void 0 };
  const [games, rawResults] = await Promise.all([
    db.select({ id: officialGames.id, teamCode: officialGames.teamCode, opponentCode: officialGames.opponentCode, homeAway: officialGames.homeAway, seasonPhase: officialGames.seasonPhase, weekLabel: officialGames.weekLabel, kickoffAt: officialGames.kickoffAt, broadcast: officialGames.broadcast, sourceUrl: officialGames.sourceUrl, daznUrl: officialGames.daznUrl, fetchedAt: officialGames.fetchedAt }).from(officialGames).orderBy(asc(officialGames.kickoffAt)),
    db.select({ externalId: officialScoreboardGames.externalId, seasonPhase: officialScoreboardGames.seasonPhase, weekLabel: officialScoreboardGames.weekLabel, awayTeamCode: officialScoreboardGames.awayTeamCode, homeTeamCode: officialScoreboardGames.homeTeamCode, awayScore: officialScoreboardGames.awayScore, homeScore: officialScoreboardGames.homeScore, gameState: officialScoreboardGames.gameState, kickoffAt: officialScoreboardGames.kickoffAt, gameUrl: officialScoreboardGames.gameUrl, sourceUrl: officialScoreboardGames.sourceUrl, fetchedAt: officialScoreboardGames.fetchedAt, nflHighlightUrl: officialScoreboardGames.nflHighlightUrl }).from(officialScoreboardGames).orderBy(desc(officialScoreboardGames.fetchedAt))
  ]);
  const now = /* @__PURE__ */ new Date();
  const liveScoreboardFallbacks = rawResults.flatMap((score, index2) => {
    const hasScheduleRow = games.some((game) => findOfficialScoreForGame([score], game));
    if (!shouldCreateScoreboardCalendarFallback(score, hasScheduleRow, now)) return [];
    const kickoffAt = score.kickoffAt ?? score.fetchedAt;
    return [
      { id: -(index2 * 2 + 1), teamCode: score.awayTeamCode, opponentCode: score.homeTeamCode, homeAway: "away", seasonPhase: score.seasonPhase, weekLabel: score.weekLabel, kickoffAt, broadcast: null, sourceUrl: score.gameUrl, daznUrl: null, fetchedAt: score.fetchedAt, liveScoreboardFallback: !isOfficialFinal(score) && !score.kickoffAt },
      { id: -(index2 * 2 + 2), teamCode: score.homeTeamCode, opponentCode: score.awayTeamCode, homeAway: "home", seasonPhase: score.seasonPhase, weekLabel: score.weekLabel, kickoffAt, broadcast: null, sourceUrl: score.gameUrl, daznUrl: null, fetchedAt: score.fetchedAt, liveScoreboardFallback: !isOfficialFinal(score) && !score.kickoffAt }
    ];
  });
  const synchronizedGames = games.map((game) => {
    const score = findOfficialScoreForGame(rawResults, game);
    if (score?.kickoffAt) {
      return { ...game, kickoffAt: score.kickoffAt };
    }
    return game;
  });
  const calendar = selectRelevantCalendarGames([...synchronizedGames, ...liveScoreboardFallbacks], teamCode, now).map((game) => attachOfficialScore(game, rawResults));
  const lastUpdatedAt = calendar.map((game) => game.fetchedAt).filter((value) => Boolean(value)).sort((a, b) => b.getTime() - a.getTime())[0];
  return { calendar, lastUpdatedAt };
}
async function getOfficialGamesForDaznMatching() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(officialGames).orderBy(asc(officialGames.kickoffAt));
}
async function upsertOfficialGameDaznLinks(links) {
  if (!links.length) return;
  const db = await getDb();
  if (!db) throw new Error("Database is not available for DAZN link cache");
  const matchedAt = /* @__PURE__ */ new Date();
  for (const link of links) await db.update(officialGames).set({ daznUrl: link.daznUrl, daznSourceUrl: link.sourceUrl, daznMatchedAt: matchedAt }).where(eq(officialGames.externalId, link.externalId));
}

// server/_core/cookies.ts
function isSecureRequest(req) {
  if (req.protocol === "https") return true;
  const forwardedProto = req.headers["x-forwarded-proto"];
  if (!forwardedProto) return false;
  const protoList = Array.isArray(forwardedProto) ? forwardedProto : forwardedProto.split(",");
  return protoList.some((proto) => proto.trim().toLowerCase() === "https");
}
function getSessionCookieOptions(req) {
  return {
    httpOnly: true,
    path: "/",
    sameSite: "none",
    secure: isSecureRequest(req)
  };
}

// shared/_core/errors.ts
var HttpError = class extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
    this.name = "HttpError";
  }
};
var ForbiddenError = (msg) => new HttpError(403, msg);

// server/_core/sdk.ts
import axios from "axios";
import { parse as parseCookieHeader } from "cookie";
import { SignJWT, jwtVerify } from "jose";
var isNonEmptyString = (value) => typeof value === "string" && value.length > 0;
var EXCHANGE_TOKEN_PATH = `/webdev.v1.WebDevAuthPublicService/ExchangeToken`;
var GET_USER_INFO_PATH = `/webdev.v1.WebDevAuthPublicService/GetUserInfo`;
var GET_USER_INFO_WITH_JWT_PATH = `/webdev.v1.WebDevAuthPublicService/GetUserInfoWithJwt`;
var OAuthService = class {
  constructor(client) {
    this.client = client;
    console.log("[OAuth] Initialized with baseURL:", ENV.oAuthServerUrl);
    if (!ENV.oAuthServerUrl) {
      console.error(
        "[OAuth] ERROR: OAUTH_SERVER_URL is not configured! Set OAUTH_SERVER_URL environment variable."
      );
    }
  }
  decodeState(state) {
    return decodeOAuthState(state).redirectUri;
  }
  async getTokenByCode(code, state) {
    const payload = {
      clientId: ENV.appId,
      grantType: "authorization_code",
      code,
      redirectUri: this.decodeState(state)
    };
    const { data } = await this.client.post(
      EXCHANGE_TOKEN_PATH,
      payload
    );
    return data;
  }
  async getUserInfoByToken(token) {
    const { data } = await this.client.post(
      GET_USER_INFO_PATH,
      {
        accessToken: token.accessToken
      }
    );
    return data;
  }
};
var createOAuthHttpClient = () => axios.create({
  baseURL: ENV.oAuthServerUrl,
  timeout: AXIOS_TIMEOUT_MS
});
var SDKServer = class {
  client;
  oauthService;
  constructor(client = createOAuthHttpClient()) {
    this.client = client;
    this.oauthService = new OAuthService(this.client);
  }
  deriveLoginMethod(platforms, fallback) {
    if (fallback && fallback.length > 0) return fallback;
    if (!Array.isArray(platforms) || platforms.length === 0) return null;
    const set = new Set(
      platforms.filter((p) => typeof p === "string")
    );
    if (set.has("REGISTERED_PLATFORM_EMAIL")) return "email";
    if (set.has("REGISTERED_PLATFORM_GOOGLE")) return "google";
    if (set.has("REGISTERED_PLATFORM_APPLE")) return "apple";
    if (set.has("REGISTERED_PLATFORM_MICROSOFT") || set.has("REGISTERED_PLATFORM_AZURE"))
      return "microsoft";
    if (set.has("REGISTERED_PLATFORM_GITHUB")) return "github";
    const first = Array.from(set)[0];
    return first ? first.toLowerCase() : null;
  }
  /**
   * Exchange OAuth authorization code for access token
   * @example
   * const tokenResponse = await sdk.exchangeCodeForToken(code, state);
   */
  async exchangeCodeForToken(code, state) {
    return this.oauthService.getTokenByCode(code, state);
  }
  /**
   * Get user information using access token
   * @example
   * const userInfo = await sdk.getUserInfo(tokenResponse.accessToken);
   */
  async getUserInfo(accessToken) {
    const data = await this.oauthService.getUserInfoByToken({
      accessToken
    });
    const loginMethod = this.deriveLoginMethod(
      data?.platforms,
      data?.platform ?? data.platform ?? null
    );
    return {
      ...data,
      platform: loginMethod,
      loginMethod
    };
  }
  parseCookies(cookieHeader) {
    if (!cookieHeader) {
      return /* @__PURE__ */ new Map();
    }
    const parsed = parseCookieHeader(cookieHeader);
    return new Map(Object.entries(parsed));
  }
  getSessionSecret() {
    const secret = ENV.cookieSecret;
    return new TextEncoder().encode(secret);
  }
  /**
   * Create a session token for a Manus user openId
   * @example
   * const sessionToken = await sdk.createSessionToken(userInfo.openId);
   */
  async createSessionToken(openId, options = {}) {
    return this.signSession(
      {
        openId,
        appId: ENV.appId,
        name: options.name || ""
      },
      options
    );
  }
  async signSession(payload, options = {}) {
    const issuedAt = Date.now();
    const expiresInMs = options.expiresInMs ?? ONE_YEAR_MS;
    const expirationSeconds = Math.floor((issuedAt + expiresInMs) / 1e3);
    const secretKey = this.getSessionSecret();
    return new SignJWT({
      openId: payload.openId,
      appId: payload.appId,
      name: payload.name
    }).setProtectedHeader({ alg: "HS256", typ: "JWT" }).setExpirationTime(expirationSeconds).sign(secretKey);
  }
  async verifySession(cookieValue) {
    if (!cookieValue) {
      console.warn("[Auth] Missing session cookie");
      return null;
    }
    try {
      const secretKey = this.getSessionSecret();
      const { payload } = await jwtVerify(cookieValue, secretKey, {
        algorithms: ["HS256"]
      });
      const { openId, appId, name } = payload;
      if (!isNonEmptyString(openId) || !isNonEmptyString(appId) || !isNonEmptyString(name)) {
        console.warn("[Auth] Session payload missing required fields");
        return null;
      }
      return {
        openId,
        appId,
        name
      };
    } catch (error) {
      console.warn("[Auth] Session verification failed", String(error));
      return null;
    }
  }
  async getUserInfoWithJwt(jwtToken) {
    const payload = {
      jwtToken,
      projectId: ENV.appId
    };
    const { data } = await this.client.post(
      GET_USER_INFO_WITH_JWT_PATH,
      payload
    );
    const loginMethod = this.deriveLoginMethod(
      data?.platforms,
      data?.platform ?? data.platform ?? null
    );
    return {
      ...data,
      platform: loginMethod,
      loginMethod
    };
  }
  async authenticateRequest(req) {
    const cookies = this.parseCookies(req.headers.cookie);
    let sessionToken = cookies.get(COOKIE_NAME);
    if (!sessionToken) {
      const authHeader = req.headers.authorization;
      if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
        sessionToken = authHeader.slice(7);
      }
    }
    const session = await this.verifySession(sessionToken);
    if (!session) {
      throw ForbiddenError("Invalid session cookie");
    }
    if (session.openId.startsWith(CRON_OPEN_ID_PREFIX)) {
      const userInfo = await this.getUserInfoWithJwt(sessionToken ?? "");
      const taskUid = userInfo.taskUid ?? null;
      if (!taskUid) {
        throw ForbiddenError("Cron session missing task_uid");
      }
      return buildCronUser(userInfo);
    }
    const sessionUserId = session.openId;
    const signedInAt = /* @__PURE__ */ new Date();
    let user = await getUserByOpenId(sessionUserId);
    if (!user) {
      try {
        const userInfo = await this.getUserInfoWithJwt(sessionToken ?? "");
        await upsertUser({
          openId: userInfo.openId,
          name: userInfo.name || null,
          email: userInfo.email ?? null,
          loginMethod: userInfo.loginMethod ?? userInfo.platform ?? null,
          lastSignedIn: signedInAt
        });
        user = await getUserByOpenId(userInfo.openId);
      } catch (error) {
        console.error("[Auth] Failed to sync user from OAuth:", error);
        throw ForbiddenError("Failed to sync user info");
      }
    }
    if (!user) {
      throw ForbiddenError("User not found");
    }
    await upsertUser({
      openId: user.openId,
      lastSignedIn: signedInAt
    });
    return user;
  }
};
var CRON_OPEN_ID_PREFIX = "cron_";
function buildCronUser(userInfo) {
  const now = /* @__PURE__ */ new Date();
  return {
    id: -1,
    openId: userInfo.openId,
    name: userInfo.name || "Manus Scheduled Task",
    email: null,
    loginMethod: null,
    role: "user",
    createdAt: now,
    updatedAt: now,
    lastSignedIn: now,
    taskUid: userInfo.taskUid ?? void 0,
    isCron: true
  };
}
var sdk = new SDKServer();

// server/_core/oauth.ts
function getQueryParam(req, key) {
  const value = req.query[key];
  return typeof value === "string" ? value : void 0;
}
function registerOAuthRoutes(app2) {
  app2.get("/api/oauth/callback", async (req, res) => {
    const code = getQueryParam(req, "code");
    const state = getQueryParam(req, "state");
    if (!code || !state) {
      res.status(400).json({ error: "code and state are required" });
      return;
    }
    const { nonce } = decodeOAuthState(state);
    const expectedNonce = parseCookieHeader2(req.headers.cookie ?? "")[OAUTH_STATE_COOKIE];
    if (!nonce || nonce !== expectedNonce) {
      res.status(403).json({ error: "invalid oauth state" });
      return;
    }
    res.clearCookie(OAUTH_STATE_COOKIE, { path: "/", secure: true, sameSite: "none" });
    try {
      const tokenResponse = await sdk.exchangeCodeForToken(code, state);
      const userInfo = await sdk.getUserInfo(tokenResponse.accessToken);
      if (!userInfo.openId) {
        res.status(400).json({ error: "openId missing from user info" });
        return;
      }
      await upsertUser({
        openId: userInfo.openId,
        name: userInfo.name || null,
        email: userInfo.email ?? null,
        loginMethod: userInfo.loginMethod ?? userInfo.platform ?? null,
        lastSignedIn: /* @__PURE__ */ new Date()
      });
      const sessionToken = await sdk.createSessionToken(userInfo.openId, {
        name: userInfo.name || "",
        expiresInMs: ONE_YEAR_MS
      });
      const cookieOptions = getSessionCookieOptions(req);
      res.cookie(COOKIE_NAME, sessionToken, { ...cookieOptions, maxAge: ONE_YEAR_MS });
      res.redirect(302, "/");
    } catch (error) {
      console.error("[OAuth] Callback failed", error);
      res.status(500).json({ error: "OAuth callback failed" });
    }
  });
}

// server/_core/storageProxy.ts
function registerStorageProxy(app2) {
  app2.get("/manus-storage/*", (req, res) => {
    const key = req.params[0];
    if (!key) {
      res.status(400).send("Missing storage key");
      return;
    }
    res.redirect(307, `https://nfl-fanhub-japan.com/manus-storage/${key}`);
  });
}

// server/_core/systemRouter.ts
import { z } from "zod";

// server/_core/notification.ts
import { TRPCError } from "@trpc/server";
var TITLE_MAX_LENGTH = 1200;
var CONTENT_MAX_LENGTH = 2e4;
var trimValue = (value) => value.trim();
var isNonEmptyString2 = (value) => typeof value === "string" && value.trim().length > 0;
var buildEndpointUrl = (baseUrl) => {
  const normalizedBase = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  return new URL(
    "webdevtoken.v1.WebDevService/SendNotification",
    normalizedBase
  ).toString();
};
var validatePayload = (input) => {
  if (!isNonEmptyString2(input.title)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Notification title is required."
    });
  }
  if (!isNonEmptyString2(input.content)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Notification content is required."
    });
  }
  const title = trimValue(input.title);
  const content = trimValue(input.content);
  if (title.length > TITLE_MAX_LENGTH) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Notification title must be at most ${TITLE_MAX_LENGTH} characters.`
    });
  }
  if (content.length > CONTENT_MAX_LENGTH) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Notification content must be at most ${CONTENT_MAX_LENGTH} characters.`
    });
  }
  return { title, content };
};
async function notifyOwner(payload) {
  const { title, content } = validatePayload(payload);
  if (!ENV.forgeApiUrl) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Notification service URL is not configured."
    });
  }
  if (!ENV.forgeApiKey) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Notification service API key is not configured."
    });
  }
  const endpoint = buildEndpointUrl(ENV.forgeApiUrl);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${ENV.forgeApiKey}`,
        "content-type": "application/json",
        "connect-protocol-version": "1"
      },
      body: JSON.stringify({ title, content })
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      console.warn(
        `[Notification] Failed to notify owner (${response.status} ${response.statusText})${detail ? `: ${detail}` : ""}`
      );
      return false;
    }
    return true;
  } catch (error) {
    console.warn("[Notification] Error calling notification service:", error);
    return false;
  }
}

// server/_core/trpc.ts
import { initTRPC, TRPCError as TRPCError2 } from "@trpc/server";
import superjson from "superjson";
var t = initTRPC.context().create({
  transformer: superjson
});
var router = t.router;
var publicProcedure = t.procedure;
var requireUser = t.middleware(async (opts) => {
  const { ctx, next } = opts;
  if (!ctx.user) {
    throw new TRPCError2({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
  }
  return next({
    ctx: {
      ...ctx,
      user: ctx.user
    }
  });
});
var protectedProcedure = t.procedure.use(requireUser);
var adminProcedure = t.procedure.use(
  t.middleware(async (opts) => {
    const { ctx, next } = opts;
    if (!ctx.user || ctx.user.role !== "admin") {
      throw new TRPCError2({ code: "FORBIDDEN", message: NOT_ADMIN_ERR_MSG });
    }
    return next({
      ctx: {
        ...ctx,
        user: ctx.user
      }
    });
  })
);

// server/_core/systemRouter.ts
var systemRouter = router({
  health: publicProcedure.input(
    z.object({
      timestamp: z.number().min(0, "timestamp cannot be negative")
    })
  ).query(() => ({
    ok: true
  })),
  notifyOwner: adminProcedure.input(
    z.object({
      title: z.string().min(1, "title is required"),
      content: z.string().min(1, "content is required")
    })
  ).mutation(async ({ input }) => {
    const delivered = await notifyOwner(input);
    return {
      success: delivered
    };
  })
});

// server/officialFeeds.ts
import { createHash as createHash2 } from "node:crypto";
import { asc as asc2, desc as desc2, gte as gte2, lt as lt2 } from "drizzle-orm";

// server/officialTeamData.ts
import { createHash } from "node:crypto";

// shared/season.ts
var SEASON_ROLLOVER_MONTH = 7;
function nflSeasonFor(date = /* @__PURE__ */ new Date()) {
  return date.getUTCMonth() + 1 >= SEASON_ROLLOVER_MONTH ? date.getUTCFullYear() : date.getUTCFullYear() - 1;
}

// server/officialTeamData.ts
var TEAM_DOMAINS = {
  ARI: "azcardinals.com",
  ATL: "atlantafalcons.com",
  BAL: "baltimoreravens.com",
  BUF: "buffalobills.com",
  CAR: "panthers.com",
  CHI: "chicagobears.com",
  CIN: "bengals.com",
  CLE: "clevelandbrowns.com",
  DAL: "dallascowboys.com",
  DEN: "denverbroncos.com",
  DET: "detroitlions.com",
  GB: "packers.com",
  HOU: "houstontexans.com",
  IND: "colts.com",
  JAX: "jaguars.com",
  KC: "chiefs.com",
  LAC: "chargers.com",
  LAR: "therams.com",
  LV: "raiders.com",
  MIA: "miamidolphins.com",
  MIN: "vikings.com",
  NE: "patriots.com",
  NO: "neworleanssaints.com",
  NYG: "giants.com",
  NYJ: "newyorkjets.com",
  PHI: "philadelphiaeagles.com",
  PIT: "steelers.com",
  SF: "49ers.com",
  SEA: "seahawks.com",
  TB: "buccaneers.com",
  TEN: "titansonline.com",
  WAS: "commanders.com"
};
var TEAM_NAMES = {
  ARI: "Arizona Cardinals",
  ATL: "Atlanta Falcons",
  BAL: "Baltimore Ravens",
  BUF: "Buffalo Bills",
  CAR: "Carolina Panthers",
  CHI: "Chicago Bears",
  CIN: "Cincinnati Bengals",
  CLE: "Cleveland Browns",
  DAL: "Dallas Cowboys",
  DEN: "Denver Broncos",
  DET: "Detroit Lions",
  GB: "Green Bay Packers",
  HOU: "Houston Texans",
  IND: "Indianapolis Colts",
  JAX: "Jacksonville Jaguars",
  KC: "Kansas City Chiefs",
  LAC: "Los Angeles Chargers",
  LAR: "Los Angeles Rams",
  LV: "Las Vegas Raiders",
  MIA: "Miami Dolphins",
  MIN: "Minnesota Vikings",
  NE: "New England Patriots",
  NO: "New Orleans Saints",
  NYG: "New York Giants",
  NYJ: "New York Jets",
  PHI: "Philadelphia Eagles",
  PIT: "Pittsburgh Steelers",
  SF: "San Francisco 49ers",
  SEA: "Seattle Seahawks",
  TB: "Tampa Bay Buccaneers",
  TEN: "Tennessee Titans",
  WAS: "Washington Commanders"
};
var TEAM_NICKNAMES = {
  ARI: "Cardinals",
  ATL: "Falcons",
  BAL: "Ravens",
  BUF: "Bills",
  CAR: "Panthers",
  CHI: "Bears",
  CIN: "Bengals",
  CLE: "Browns",
  DAL: "Cowboys",
  DEN: "Broncos",
  DET: "Lions",
  GB: "Packers",
  HOU: "Texans",
  IND: "Colts",
  JAX: "Jaguars",
  KC: "Chiefs",
  LAC: "Chargers",
  LAR: "Rams",
  LV: "Raiders",
  MIA: "Dolphins",
  MIN: "Vikings",
  NE: "Patriots",
  NO: "Saints",
  NYG: "Giants",
  NYJ: "Jets",
  PHI: "Eagles",
  PIT: "Steelers",
  SF: "49ers",
  SEA: "Seahawks",
  TB: "Buccaneers",
  TEN: "Titans",
  WAS: "Commanders"
};
function decodeCodePoint(value, radix) {
  const codePoint = Number.parseInt(value, radix);
  return Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 1114111 ? String.fromCodePoint(codePoint) : `&#${radix === 16 ? "x" : ""}${value};`;
}
function normalizeOfficialText(value) {
  const withoutTags = value.replace(/<[^>]+>/g, " ");
  const decodeEntitiesOnce = (input) => input.replace(/&#x([0-9a-f]+);?/gi, (_, hex) => decodeCodePoint(hex, 16)).replace(/&#(\d+);?/g, (_, decimal) => decodeCodePoint(decimal, 10)).replace(/&(nbsp|amp|apos|quot|lt|gt);/gi, (_, name) => ({ nbsp: " ", amp: "&", apos: "'", quot: '"', lt: "<", gt: ">" })[name.toLowerCase()] ?? _);
  let decodedEntities = withoutTags;
  for (let pass = 0; pass < 3; pass += 1) {
    const next = decodeEntitiesOnce(decodedEntities);
    if (next === decodedEntities) break;
    decodedEntities = next;
  }
  const repaired = /[ÃÂâ]/.test(decodedEntities) ? Buffer.from(decodedEntities, "latin1").toString("utf8") : decodedEntities;
  return (repaired.includes("") ? decodedEntities : repaired).normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
}
var text2 = normalizeOfficialText;
function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}
function currentSeason() {
  return nflSeasonFor();
}
function getOfficialTeamDataSources(teamCode) {
  const domain = TEAM_DOMAINS[teamCode];
  const name = TEAM_NAMES[teamCode];
  if (!domain || !name) throw new Error(`Unsupported NFL team code: ${teamCode}`);
  const slug = name.toLowerCase().replace(/\s+/g, "-");
  return {
    leagueScheduleUrl: `https://www.nfl.com/schedules/${currentSeason()}/by-team/${slug}`,
    scheduleUrl: `https://www.${domain}/schedule/`,
    rosterUrl: `https://www.${domain}/team/players-roster/`
  };
}
function parseKickoff(value) {
  const match = value.match(/^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}:\d{2}:\d{2})\s+([+-]\d{2}:\d{2})$/);
  if (!match) return void 0;
  const [, month, day, year, time, offset] = match;
  const date = /* @__PURE__ */ new Date(`${year}-${month}-${day}T${time}${offset}`);
  return Number.isNaN(date.getTime()) || date.getUTCFullYear() < 2e3 ? void 0 : date;
}
function parseLeagueKickoff(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) || date.getUTCFullYear() < 2e3 ? void 0 : date;
}
function phaseFor(kickoffAt, sourceText) {
  if (/pre\s*season|\bPRE\b/i.test(sourceText) || kickoffAt.getUTCMonth() === 7) return "preseason";
  if (/post\s*season|playoff/i.test(sourceText)) return "postseason";
  return "regular";
}
var POSTSEASON_ROUND_LABELS = {
  "1": "WILD CARD",
  "2": "DIVISIONAL",
  "3": "CONF CHAMP",
  "4": "SUPER BOWL"
};
function postseasonRoundLabel(round) {
  return POSTSEASON_ROUND_LABELS[String(round)] ?? `POSTSEASON ${round}`;
}
function fallbackWeekLabel(kickoffAt, seasonPhase) {
  if (seasonPhase === "postseason") return null;
  const season = kickoffAt.getUTCFullYear();
  const anchorMonth = seasonPhase === "preseason" ? 7 : 8;
  const first = new Date(Date.UTC(season, anchorMonth, 1));
  const firstThursdayOffset = (4 - first.getUTCDay() + 7) % 7;
  const firstThursday = new Date(Date.UTC(season, anchorMonth, 1 + firstThursdayOffset));
  if (seasonPhase === "preseason") firstThursday.setUTCDate(firstThursday.getUTCDate() + 7);
  const week = Math.floor((kickoffAt.getTime() - firstThursday.getTime()) / (7 * 24 * 60 * 60 * 1e3)) + 1;
  if (week < 1 || week > (seasonPhase === "preseason" ? 5 : 18)) return null;
  return seasonPhase === "preseason" ? `PRESEASON WEEK ${week}` : `WEEK ${week}`;
}
function gameEntry(teamCode, opponentCode, homeAway, kickoffAt, seasonPhase, weekLabel, venue, broadcast, sourceUrl) {
  return { externalId: hash(`${teamCode}:${kickoffAt.toISOString()}:${opponentCode}`), teamCode, opponentCode, homeAway, seasonPhase, weekLabel, kickoffAt, venue, broadcast, sourceUrl, fetchedAt: /* @__PURE__ */ new Date() };
}
function parseOfficialSchedulePage(html, teamCode, sourceUrl) {
  const teamName = TEAM_NAMES[teamCode];
  if (!teamName) return [];
  const games = [];
  const cards = html.split(/(?=<div class="nfl-o-matchup-cards\b)/gi);
  for (const card of cards) {
    const kickoffValue = card.match(/data-gametime="([^"]+)"/i)?.[1];
    const kickoffAt = kickoffValue ? parseKickoff(kickoffValue) : void 0;
    if (!kickoffAt) continue;
    const matchedTeams = Object.entries(TEAM_NAMES).filter(([, name]) => card.includes(name));
    const opponent = matchedTeams.find(([code]) => code !== teamCode);
    if (!opponent || !card.includes(teamName)) continue;
    const atVs = card.match(/nfl-o-matchup-cards__team-game-location[^>]*>\s*<span>\s*(AT|VS)\s*<\/span>/i)?.[1]?.toUpperCase();
    if (!atVs) continue;
    const weekLabel = text2(card.match(/nfl-o-matchup-cards__date-info[^>]*>\s*<strong>([\s\S]*?)<\/strong>/i)?.[1] ?? "") || null;
    const venue = text2(card.match(/nfl-o-matchup-cards__venue--location[^>]*>([\s\S]*?)<\/span>/i)?.[1] ?? "") || null;
    const broadcast = text2(card.match(/nfl-o-matchup-cards__broadcast[^>]*>([\s\S]*?)<\/[^>]+>/i)?.[1] ?? "") || null;
    games.push(gameEntry(teamCode, opponent[0], atVs === "AT" ? "away" : "home", kickoffAt, phaseFor(kickoffAt, card), weekLabel, venue, broadcast, sourceUrl));
  }
  return games;
}
function resolveCardKickoff(card, weekNum, season, isPreseason, postseasonRound = null) {
  const isExplicitTbd = /\bTBD\b/i.test(card);
  const kickoffValue = card.match(/(?:datetime|data-gametime|data-start-date|data-iso-time)="([^"]+)"/i)?.[1];
  if (kickoffValue) {
    const parsed = parseLeagueKickoff(kickoffValue) ?? parseKickoff(kickoffValue);
    if (parsed) {
      if (isExplicitTbd) parsed.setUTCSeconds(59);
      return parsed;
    }
  }
  const dateMatch = card.match(/\b(Jan(?:uary)?|Feb(?:ruary)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/i);
  if (dateMatch) {
    const monthNames = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    const monthIdx = monthNames.findIndex((m) => dateMatch[1].toLowerCase().startsWith(m));
    if (monthIdx !== -1) {
      const day = Number.parseInt(dateMatch[2], 10);
      const year = monthIdx < 5 ? season + 1 : season;
      return new Date(Date.UTC(year, monthIdx, day, 18, 0, 59));
    }
  }
  if (isPreseason) {
    const preWeek1Sunday = new Date(Date.UTC(season, 7, 9, 18, 0, 59));
    return new Date(preWeek1Sunday.getTime() + ((weekNum ?? 1) - 1) * 7 * 24 * 60 * 60 * 1e3);
  }
  const week1Sunday = new Date(Date.UTC(season, 8, 13, 18, 0, 59));
  const weekMs = 7 * 24 * 60 * 60 * 1e3;
  if (postseasonRound) {
    const weeksAfterWeek18 = postseasonRound + (postseasonRound >= 4 ? 1 : 0);
    return new Date(week1Sunday.getTime() + (17 + weeksAfterWeek18) * weekMs);
  }
  if (weekNum && weekNum >= 1 && weekNum <= 18) {
    return new Date(week1Sunday.getTime() + (weekNum - 1) * weekMs);
  }
  return void 0;
}
function parseNFLLeagueSchedulePage(html, teamCode, sourceUrl) {
  const teamName = TEAM_NAMES[teamCode];
  const teamNickname = TEAM_NICKNAMES[teamCode] ?? teamName.split(" ").at(-1);
  if (!teamName) return [];
  const season = currentSeason();
  const games = [];
  const weekHeaders = Array.from(html.matchAll(/<h[2-4][^>]*>\s*(?:(Preseason)\s+)?Week\s+(\d+)\s*<\/h[2-4]>/gi));
  const sectionHeaders = Array.from(html.matchAll(/<h2[^>]*>\s*(PRE|REGULAR|POST)\s*SEASON\s*<\/h2>/gi));
  const cardMatches = Array.from(html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi));
  for (const match of cardMatches) {
    const card = match[0];
    if (card.includes("score-strip") || card.includes("nfl-c-header")) continue;
    const hasTeam = card.includes(teamName) || card.includes(teamNickname);
    if (!hasTeam) continue;
    const opponentEntry = Object.entries(TEAM_NAMES).find(([code, name]) => {
      if (code === teamCode) return false;
      const nick = TEAM_NICKNAMES[code];
      return card.includes(name) || nick && card.includes(nick);
    });
    if (!opponentEntry) continue;
    const [oppCode, oppName] = opponentEntry;
    const oppNickname = TEAM_NICKNAMES[oppCode] ?? oppName.split(" ").at(-1);
    const plain = text2(card);
    const headerMatch = weekHeaders.filter((header) => (header.index ?? -1) <= (match.index ?? -1)).at(-1);
    const inlineWeek = plain.match(/(?:Preseason\s+)?Week\s+(\d+)/i)?.[1];
    const resolvedWeekStr = headerMatch?.[2] ?? inlineWeek;
    const weekNum = resolvedWeekStr ? Number.parseInt(resolvedWeekStr, 10) : null;
    const gamePathPhase = card.match(/href="[^"]*\/games\/[^"]*-(pre|reg|post)-(\d+)"/i);
    const section = sectionHeaders.filter((header) => (header.index ?? -1) <= (match.index ?? -1)).at(-1)?.[1]?.toUpperCase();
    const phaseCode = gamePathPhase?.[1]?.toLowerCase() ?? (section === "POST" ? "post" : section === "PRE" ? "pre" : section === "REGULAR" ? "reg" : null);
    const isPostseason = phaseCode === "post";
    const isPreseason = phaseCode ? phaseCode === "pre" : Boolean(headerMatch?.[1]) || /pre\s*season|\bPRE\b/i.test(card);
    const postseasonRound = isPostseason ? Number.parseInt(gamePathPhase?.[2] ?? resolvedWeekStr ?? "", 10) || null : null;
    const kickoffAt = resolveCardKickoff(card, isPostseason ? null : weekNum, season, isPreseason, postseasonRound);
    if (!kickoffAt) continue;
    const seasonPhase = isPostseason ? "postseason" : isPreseason ? "preseason" : phaseCode === "reg" ? "regular" : phaseFor(kickoffAt, card);
    let homeAway = null;
    if (new RegExp(`${teamNickname}\\s+(?:at|@)\\s+${oppNickname}`, "i").test(plain) || new RegExp(`@\\s*${oppNickname}`, "i").test(plain)) {
      homeAway = "away";
    } else if (new RegExp(`${oppNickname}\\s+(?:at|@)\\s+${teamNickname}`, "i").test(plain) || new RegExp(`@\\s*${teamNickname}`, "i").test(plain)) {
      homeAway = "home";
    } else if (new RegExp(`${teamNickname}\\s+vs\\.?\\s+${oppNickname}`, "i").test(plain) || new RegExp(`vs\\.?\\s+${oppNickname}`, "i").test(plain)) {
      homeAway = "home";
    } else if (new RegExp(`${oppNickname}\\s+vs\\.?\\s+${teamNickname}`, "i").test(plain)) {
      homeAway = "away";
    } else {
      const teamIdx = plain.indexOf(teamNickname);
      const oppIdx = plain.indexOf(oppNickname);
      if (teamIdx !== -1 && oppIdx !== -1) {
        homeAway = teamIdx < oppIdx ? "away" : "home";
      } else {
        homeAway = "home";
      }
    }
    const weekLabel = isPostseason ? postseasonRound ? postseasonRoundLabel(postseasonRound) : null : weekNum ? isPreseason ? `PRESEASON WEEK ${weekNum}` : `WEEK ${weekNum}` : fallbackWeekLabel(kickoffAt, seasonPhase);
    const venue = text2(card.match(/(?:venue|stadium|location)[^>]*>([\s\S]*?)<\//i)?.[1] ?? "") || null;
    const broadcast = plain.match(/\b(CBS|FOX|NBC|ESPN|NFLN|PRIME|NETFLIX)\b/i)?.[0] ?? null;
    const entry = gameEntry(teamCode, oppCode, homeAway, kickoffAt, seasonPhase, weekLabel, venue, broadcast, sourceUrl);
    if (!games.some((g) => g.externalId === entry.externalId || entry.weekLabel && g.weekLabel === entry.weekLabel)) {
      games.push(entry);
    }
  }
  return games;
}
function parseOfficialRosterPage(html, teamCode, sourceUrl) {
  const statusStarts = Array.from(html.matchAll(/<span class="nfl-o-roster__title-status">([\s\S]*?)<\/span>/gi));
  const entries = [];
  for (let index2 = 0; index2 < statusStarts.length; index2 += 1) {
    const match = statusStarts[index2];
    const status = normalizeOfficialText(match[1]);
    const end = statusStarts[index2 + 1]?.index ?? html.length;
    const section = html.slice(match.index, end);
    for (const rowMatch of Array.from(section.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi))) {
      const row = rowMatch[1];
      const playerName2 = normalizeOfficialText(row.match(/nfl-o-roster__player-name[^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i)?.[1] ?? "");
      if (!playerName2) continue;
      const cells = Array.from(row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi), (cell) => normalizeOfficialText(cell[1] ?? ""));
      entries.push({ externalId: hash(`${teamCode}:${playerName2}:${status}`), teamCode, playerName: playerName2, jerseyNumber: cells[1] || null, position: cells[2] || "\u2014", rosterStatus: status || "Active", sourceUrl, fetchedAt: /* @__PURE__ */ new Date() });
    }
  }
  return entries;
}
function selectPreferredSchedule(leagueGames, teamGames) {
  return leagueGames.length > 0 ? leagueGames : teamGames;
}
async function fetchOfficialHtml(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25e3);
  try {
    const response = await fetch(url, { signal: controller.signal, headers: { Accept: "text/html", "User-Agent": "Mozilla/5.0 NFLFanHubJapan/1.0" } });
    if (!response.ok) throw new Error(`Official page request failed: ${response.status}`);
    return response.text();
  } finally {
    clearTimeout(timeout);
  }
}
async function refreshOfficialTeamData(teamCode) {
  const { leagueScheduleUrl, scheduleUrl, rosterUrl } = getOfficialTeamDataSources(teamCode);
  const [leagueResult, scheduleResult, rosterResult] = await Promise.allSettled([fetchOfficialHtml(leagueScheduleUrl), fetchOfficialHtml(scheduleUrl), fetchOfficialHtml(rosterUrl)]);
  const leagueGames = leagueResult.status === "fulfilled" ? parseNFLLeagueSchedulePage(await leagueResult.value, teamCode, leagueScheduleUrl) : [];
  const teamGames = scheduleResult.status === "fulfilled" ? parseOfficialSchedulePage(await scheduleResult.value, teamCode, scheduleUrl) : [];
  const roster = rosterResult.status === "fulfilled" ? parseOfficialRosterPage(await rosterResult.value, teamCode, rosterUrl) : [];
  const preferredGames = selectPreferredSchedule(leagueGames, teamGames);
  if (preferredGames.length > 0) await replaceOfficialGamesForTeam(teamCode, preferredGames);
  if (roster.length > 0) await replaceOfficialRosterEntriesForTeam(teamCode, roster);
  return { games: preferredGames.length, leagueGames: leagueGames.length, roster: roster.length, errors: [leagueResult, scheduleResult, rosterResult].filter((result) => result.status === "rejected").length };
}

// server/officialFeeds.ts
var NFL_OFFICIAL_INJURY_DEFAULT_URL = "https://www.nfl.com/injuries/";
var refreshWindowMs = 15 * 60 * 1e3;
var nflInjuryMaxAgeMs = 45 * 24 * 60 * 60 * 1e3;
var teamDomains = {
  ARI: "azcardinals.com",
  ATL: "atlantafalcons.com",
  BAL: "baltimoreravens.com",
  BUF: "buffalobills.com",
  CAR: "panthers.com",
  CHI: "chicagobears.com",
  CIN: "bengals.com",
  CLE: "clevelandbrowns.com",
  DAL: "dallascowboys.com",
  DEN: "denverbroncos.com",
  DET: "detroitlions.com",
  GB: "packers.com",
  HOU: "houstontexans.com",
  IND: "colts.com",
  JAX: "jaguars.com",
  KC: "chiefs.com",
  LAC: "chargers.com",
  LAR: "therams.com",
  LV: "raiders.com",
  MIA: "miamidolphins.com",
  MIN: "vikings.com",
  NE: "patriots.com",
  NO: "neworleanssaints.com",
  NYG: "giants.com",
  NYJ: "newyorkjets.com",
  PHI: "philadelphiaeagles.com",
  PIT: "steelers.com",
  SF: "49ers.com",
  SEA: "seahawks.com",
  TB: "buccaneers.com",
  TEN: "titansonline.com",
  WAS: "commanders.com"
};
var TEAM_NICKNAMES2 = {
  ARI: ["Arizona Cardinals", "Cardinals"],
  ATL: ["Atlanta Falcons", "Falcons"],
  BAL: ["Baltimore Ravens", "Ravens"],
  BUF: ["Buffalo Bills", "Bills"],
  CAR: ["Carolina Panthers", "Panthers"],
  CHI: ["Chicago Bears", "Bears"],
  CIN: ["Cincinnati Bengals", "Bengals"],
  CLE: ["Cleveland Browns", "Browns"],
  DAL: ["Dallas Cowboys", "Cowboys"],
  DEN: ["Denver Broncos", "Broncos"],
  DET: ["Detroit Lions", "Lions"],
  GB: ["Green Bay Packers", "Packers"],
  HOU: ["Houston Texans", "Texans"],
  IND: ["Indianapolis Colts", "Colts"],
  JAX: ["Jacksonville Jaguars", "Jaguars"],
  KC: ["Kansas City Chiefs", "Chiefs"],
  LAC: ["Los Angeles Chargers", "Chargers"],
  LAR: ["Los Angeles Rams", "Rams"],
  LV: ["Las Vegas Raiders", "Raiders"],
  MIA: ["Miami Dolphins", "Dolphins"],
  MIN: ["Minnesota Vikings", "Vikings"],
  NE: ["New England Patriots", "Patriots"],
  NO: ["New Orleans Saints", "Saints"],
  NYG: ["New York Giants", "Giants"],
  NYJ: ["New York Jets", "Jets"],
  PHI: ["Philadelphia Eagles", "Eagles"],
  PIT: ["Pittsburgh Steelers", "Steelers"],
  SF: ["San Francisco 49ers", "49ers", "Niners"],
  SEA: ["Seattle Seahawks", "Seahawks"],
  TB: ["Tampa Bay Buccaneers", "Buccaneers", "Bucs"],
  TEN: ["Tennessee Titans", "Titans"],
  WAS: ["Washington Commanders", "Commanders"]
};
var supportedOfficialTeamCodes = Object.keys(teamDomains);
var scheduledTeamGroups = [
  ["ARI", "ATL", "BAL", "BUF", "CAR", "CHI", "CIN", "CLE"],
  ["DAL", "DEN", "DET", "GB", "HOU", "IND", "JAX", "KC"],
  ["LAC", "LAR", "LV", "MIA", "MIN", "NE", "NO", "NYG"],
  ["NYJ", "PHI", "PIT", "SF", "SEA", "TB", "TEN", "WAS"]
];
function needsOfficialNewsTopUp(items) {
  return items.filter((item) => item.category === "news").length < 7;
}
function shouldSynchronouslyTopUpOfficialNews(items) {
  return items.length === 0;
}
var TEAM_NEWS_TOP_UP_COOLDOWN_MS = 15 * 60 * 1e3;
var lastQueuedTeamNewsTopUpAt = /* @__PURE__ */ new Map();
function queueOfficialTeamNewsTopUp(teamCode) {
  const now = Date.now();
  const lastQueuedAt = lastQueuedTeamNewsTopUpAt.get(teamCode) ?? 0;
  if (now - lastQueuedAt < TEAM_NEWS_TOP_UP_COOLDOWN_MS) return;
  lastQueuedTeamNewsTopUpAt.set(teamCode, now);
  void refreshOfficialTeamFeed(teamCode).catch((error) => {
    console.warn("[Official feed] background cache top-up unavailable", { teamCode, error: error instanceof Error ? error.message : error });
  });
}
function stripMarkup(value) {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, " ").replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/&#([0-9]+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10))).replace(/&eacute;/gi, "\xE9").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
}
function field(item, name) {
  const match = item.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, "i"));
  return match ? stripMarkup(match[1]) : "";
}
function isViewingGuide(title, sourceUrl) {
  const text4 = `${title} ${sourceUrl ?? ""}`;
  return /\b(?:how to watch|how to stream|ways to watch|ways to stream|watch live|stream live|watch on|tune in|broadcast guide|streaming guide|radio broadcast|tv schedule)\b/i.test(text4);
}
function isTeamWideCampReport(title) {
  return /\b(?:camp|training camp)\s+(?:report|observations?|notes)\b/i.test(title);
}
function isEditorialHighlight(title) {
  return /\b(?:play(?:\(s\)|s)?|highlight(?:s)?) of the day\b|\btop plays?\b/i.test(title);
}
function isNonInjuryAbsence(title) {
  return /\b(?:holdout|hold-out|contract dispute|contract negotiation|veteran rest|coach(?:'s|es)? decision)\b/i.test(title);
}
function isInjuryRelated(title, sourceUrl) {
  const text4 = `${title} ${sourceUrl ?? ""}`;
  if (isViewingGuide(title, sourceUrl) || isTeamWideCampReport(title) || isEditorialHighlight(title) || isNonInjuryAbsence(title)) return false;
  const explicitOut = /\b(?:sit|sits|sitting|ruled|remain|remains|miss|misses|missing|will be|is|was)\s+out\b|\bout\s+(?:for|with|due to|of practice|until|through)\b|\blisted as out\b|\bwill not play\b/i.test(title);
  return /\b(?:injury|injured|injuries|questionable|doubtful|inactive|inactives|medical)\b|\b(?:ir|pup)\b|practice report/i.test(text4) || explicitOut;
}
function isTransactionRelated(title, sourceUrl) {
  const text4 = `${title} ${sourceUrl ?? ""}`;
  if (isViewingGuide(title, sourceUrl) || /\b(?:autographs?|signature event|signed poster|signed memorabilia)\b/i.test(text4) || /\b(?:analysis|opinion|grades?|takeaways?|film review)\b/i.test(title)) {
    return false;
  }
  return /\b(?:transactions?|roster moves?|sign(?:ed|s)?|released?|waived|waivers?|claimed|claim|trade(?:d)?|contract(?: extension)?|extensions?|activated?|designated (?:for|to return)|placed on (?:injured reserve|ir|pup))\b/i.test(text4);
}
function classifyOfficialFeedItem(title, _summary, sourceUrl) {
  if (isTeamWideCampReport(title) || isEditorialHighlight(title) || isNonInjuryAbsence(title)) return "news";
  if (isTransactionRelated(title, sourceUrl)) return "transaction";
  if (isInjuryRelated(title, sourceUrl)) return "injury";
  return "news";
}
function getOfficialSources(teamCode) {
  const domain = teamDomains[teamCode];
  if (!domain) throw new Error(`Unsupported NFL team code: ${teamCode}`);
  return [
    { name: `${teamCode} Official News`, url: `https://www.${domain}/rss/news`, kind: "team_official" },
    { name: "NFL Official Injury Report", url: NFL_OFFICIAL_INJURY_DEFAULT_URL, kind: "nfl_official" }
  ];
}
function parseOfficialTeamRss(xml, teamCode, source) {
  const now = /* @__PURE__ */ new Date();
  const results = [];
  const itemBlocks = xml.match(/<item(?:\s[^>]*)?>[\s\S]*?<\/item>/gi) ?? [];
  for (const itemBlock of itemBlocks) {
    const item = itemBlock.replace(/^<item(?:\s[^>]*)?>/i, "").replace(/<\/item>$/i, "");
    const title = field(item, "title");
    const url = field(item, "link");
    if (!title || !url) continue;
    const rawSummary = field(item, "description") || field(item, "content:encoded");
    const summary = rawSummary.slice(0, 560) || null;
    const published = new Date(field(item, "pubDate"));
    if (Number.isNaN(published.getTime())) continue;
    const externalId = createHash2("sha256").update(`${teamCode}:${url}`).digest("hex");
    results.push({
      externalId,
      teamCode,
      sourceKind: source.kind,
      sourceName: source.name,
      sourceUrl: url,
      title,
      summary,
      category: classifyOfficialFeedItem(title, rawSummary, url),
      publishedAt: published,
      fetchedAt: now
    });
  }
  return results.sort((left, right) => right.publishedAt.getTime() - left.publishedAt.getTime()).slice(0, 24);
}
function resolveNflSeasonYear(date) {
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  return month <= 2 ? year - 1 : year;
}
async function getOfficialCurrentLeagueInjuryUrl() {
  try {
    const db = await getDb();
    if (db) {
      const now = /* @__PURE__ */ new Date();
      const activeWindowStart = new Date(now.getTime() - 6 * 60 * 60 * 1e3);
      const upcomingGames = await db.select({
        kickoffAt: officialGames.kickoffAt,
        weekLabel: officialGames.weekLabel,
        seasonPhase: officialGames.seasonPhase
      }).from(officialGames).where(gte2(officialGames.kickoffAt, activeWindowStart)).orderBy(asc2(officialGames.kickoffAt)).limit(1);
      let targetGame = upcomingGames[0];
      if (!targetGame) {
        const pastGames = await db.select({
          kickoffAt: officialGames.kickoffAt,
          weekLabel: officialGames.weekLabel,
          seasonPhase: officialGames.seasonPhase
        }).from(officialGames).where(lt2(officialGames.kickoffAt, now)).orderBy(desc2(officialGames.kickoffAt)).limit(1);
        targetGame = pastGames[0];
      }
      if (targetGame?.weekLabel) {
        const weekMatch = targetGame.weekLabel.match(/\d+/);
        const weekNum = weekMatch ? parseInt(weekMatch[0], 10) : null;
        const kickoff = targetGame.kickoffAt ?? now;
        const seasonYear = resolveNflSeasonYear(kickoff);
        let phase = "reg";
        const rawPhase = (targetGame.seasonPhase ?? "").toLowerCase();
        if (rawPhase.includes("pre")) phase = "pre";
        else if (rawPhase.includes("post") || rawPhase.includes("playoff")) phase = "post";
        if (weekNum) {
          return `https://www.nfl.com/injuries/league/${seasonYear}/${phase}${weekNum}`;
        }
      }
    }
  } catch (error) {
    console.warn("[OfficialFeed] Failed to resolve current injury URL:", error);
  }
  return NFL_OFFICIAL_INJURY_DEFAULT_URL;
}
function parseLeagueInjuriesByTeam(html, sourceUrl) {
  const now = /* @__PURE__ */ new Date();
  const cleaned = html.replace(/<(?:header|nav|footer)[\s\S]*?<\/(?:header|nav|footer)>/gi, "");
  const nameToCode = /* @__PURE__ */ new Map();
  for (const [code, names] of Object.entries(TEAM_NICKNAMES2)) {
    for (const name of names) {
      nameToCode.set(name.toLowerCase(), code);
    }
  }
  const allNamePatterns = Array.from(nameToCode.keys()).sort((a, b) => b.length - a.length).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const headerRegex = new RegExp(
    `(?:<div[^>]*class="[^"]*(?:sub-title|team-name|section-header)[^"]*"[^>]*>|<h[2-4][^>]*>|<caption[^>]*>)[^<]*(?:<span[^>]*>)?[^<]*\\b(${allNamePatterns})\\b[^<]*(?:</span>)?[^<]*</(?:div|h[2-4]|caption)>`,
    "gi"
  );
  const matches = Array.from(cleaned.matchAll(headerRegex));
  const results = [];
  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    const teamNameFound = match[1]?.trim().toLowerCase();
    const teamCode = nameToCode.get(teamNameFound);
    if (!teamCode) continue;
    const startPos = match.index + match[0].length;
    const endPos = i + 1 < matches.length ? matches[i + 1].index : cleaned.length;
    const chunk = cleaned.slice(startPos, endPos);
    const tableMatch = chunk.match(/<table[\s\S]*?<\/table>/i);
    if (!tableMatch) continue;
    const tableHtml = tableMatch[0];
    const rows = tableHtml.match(/<tr[\s\S]*?<\/tr>/gi) || [];
    const outList = [];
    const doubtfulList = [];
    const questionableList = [];
    const dnpList = [];
    for (const row of rows) {
      const nameMatch = row.match(/<a[^>]+href=["'][^"']*\/players\/[^"']*["'][^>]*>([\s\S]*?)<\/a>/i) || row.match(/<td[^>]*scope="row"[^>]*>([\s\S]*?)<\/td>/i) || row.match(/<a[^>]*class="[^"]*nfl-o-cta--link[^"]*"[^>]*>([\s\S]*?)<\/a>/i);
      if (!nameMatch) continue;
      const cleanName = stripMarkup(nameMatch[1]);
      if (!cleanName || cleanName.toLowerCase() === "player") continue;
      const tdMatches = Array.from(row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi));
      const cells = tdMatches.map((m) => stripMarkup(m[1]).trim());
      const isOut = cells.some((c) => /^(?:Out|IR|Reserve\/Injured)$/i.test(c));
      const isDoubtful = cells.some((c) => /^Doubtful$/i.test(c));
      const isQuestionable = cells.some((c) => /^Questionable$/i.test(c));
      const isDnp = cells.some((c) => /^(?:DNP|Did Not Participate In Practice)$/i.test(c) || /\bDNP\b/i.test(c));
      if (isOut) {
        outList.push(`${cleanName} (Out)`);
      } else if (isDoubtful) {
        doubtfulList.push(`${cleanName} (Doubtful)`);
      } else if (isQuestionable) {
        questionableList.push(`${cleanName} (Questionable)`);
      } else if (isDnp) {
        dnpList.push(`${cleanName} (DNP)`);
      }
    }
    const allReported = [...outList, ...doubtfulList, ...questionableList, ...dnpList].slice(0, 6);
    if (allReported.length > 0) {
      const summary = allReported.join(", ");
      results.push({
        externalId: createHash2("sha256").update(`nfl-injuries:${teamCode}:${now.toISOString().slice(0, 10)}`).digest("hex"),
        teamCode,
        sourceKind: "nfl_official",
        sourceName: "NFL Official Injury Report",
        sourceUrl,
        title: `NFL Official Injury Report \xB7 ${teamCode}`,
        summary: summary.slice(0, 560),
        category: "injury",
        publishedAt: now,
        fetchedAt: now
      });
    }
  }
  return results;
}
var lastLeagueInjuriesRefreshedAt = 0;
var LEAGUE_INJURIES_CACHE_TTL_MS = 30 * 60 * 1e3;
async function refreshAllOfficialInjuries() {
  const url = await getOfficialCurrentLeagueInjuryUrl();
  const html = await fetchOfficialHtml2(url);
  const items = parseLeagueInjuriesByTeam(html, url);
  await replaceOfficialInjuriesAllTeams(items);
  lastLeagueInjuriesRefreshedAt = Date.now();
  return items.length;
}
function ensureOfficialInjuriesFresh() {
  const now = Date.now();
  if (now - lastLeagueInjuriesRefreshedAt > LEAGUE_INJURIES_CACHE_TTL_MS) {
    lastLeagueInjuriesRefreshedAt = now;
    void refreshAllOfficialInjuries().catch((error) => {
      console.warn("[Official Injuries] Background sync failed:", error);
    });
  }
}
async function refreshOfficialNflInactives(options = {}) {
  const count = await refreshAllOfficialInjuries();
  return { reports: count };
}
async function fetchRss(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12e3);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: "application/rss+xml, application/xml, text/xml;q=0.9", "User-Agent": "NFLFanHubJapan/1.0" }
    });
    if (!response.ok) throw new Error(`Official RSS request failed: ${response.status}`);
    return await response.text();
  } finally {
    clearTimeout(timeout);
  }
}
async function fetchOfficialHtml2(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12e3);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
      }
    });
    if (!response.ok) throw new Error(`Official page request failed: ${response.status}`);
    return await response.text();
  } finally {
    clearTimeout(timeout);
  }
}
async function refreshOfficialTeamFeed(teamCode) {
  const [teamSource] = getOfficialSources(teamCode);
  const xml = await fetchRss(teamSource.url);
  const teamItems = parseOfficialTeamRss(xml, teamCode, teamSource);
  if (teamItems.length > 0) {
    await upsertOfficialFeedItems(teamItems);
  }
  await refreshAllOfficialInjuries();
  return teamItems.length;
}
async function getFreshOfficialTeamFeed(teamCode) {
  ensureOfficialInjuriesFresh();
  let items = await getOfficialFeedItems(teamCode);
  if (shouldSynchronouslyTopUpOfficialNews(items)) {
    try {
      await refreshOfficialTeamFeed(teamCode);
      items = await getOfficialFeedItems(teamCode);
    } catch (error) {
      console.warn("[Official feed] cache top-up unavailable", { teamCode, error: error instanceof Error ? error.message : error });
    }
  } else if (needsOfficialNewsTopUp(items)) {
    queueOfficialTeamNewsTopUp(teamCode);
  }
  return { items, sources: getOfficialSources(teamCode) };
}
async function cacheAgentOfficialFeed(teamCode, incomingItems) {
  getOfficialSources(teamCode);
  const teamDomain = teamDomains[teamCode];
  const now = /* @__PURE__ */ new Date();
  const items = incomingItems.slice(0, 24).flatMap((item) => {
    let url;
    try {
      url = new URL(item.sourceUrl);
    } catch {
      return [];
    }
    const isTeamDomain = url.hostname === `www.${teamDomain}` || url.hostname === teamDomain;
    const isNflDomain = url.hostname === "www.nfl.com" || url.hostname === "nfl.com";
    if (item.sourceKind === "team_official" && !isTeamDomain || item.sourceKind === "nfl_official" && !isNflDomain) return [];
    const date = new Date(item.publishedAt);
    const sourceKind = item.sourceKind;
    return [{
      externalId: createHash2("sha256").update(`${teamCode}:${item.sourceUrl}`).digest("hex"),
      teamCode,
      sourceKind,
      sourceName: sourceKind === "team_official" ? `${teamCode} Official News` : "NFL Official Injury Report",
      sourceUrl: item.sourceUrl,
      title: item.title.trim(),
      summary: item.summary?.trim().slice(0, 560) || null,
      category: sourceKind === "nfl_official" ? "injury" : item.category,
      publishedAt: Number.isNaN(date.getTime()) ? now : date,
      fetchedAt: now
    }];
  }).filter((item) => item.title && item.sourceUrl);
  await upsertOfficialFeedItems(items);
  return items.length;
}
async function refreshOfficialTeamFeedGroup(groupIndex, dependencies = {}) {
  const codes = scheduledTeamGroups[groupIndex];
  if (!codes) throw new Error(`Unsupported official feed group: ${groupIndex}`);
  const refreshFeed = dependencies.refreshFeed ?? refreshOfficialTeamFeed;
  const refreshTeamData = dependencies.refreshTeamData ?? refreshOfficialTeamData;
  const results = await Promise.allSettled(codes.map(async (teamCode) => {
    const [feed, teamData] = await Promise.allSettled([refreshFeed(teamCode), refreshTeamData(teamCode)]);
    if (feed.status === "rejected" && teamData.status === "rejected") throw feed.reason;
    return {
      teamCode,
      count: feed.status === "fulfilled" ? feed.value : 0,
      games: teamData.status === "fulfilled" ? teamData.value.games : 0,
      roster: teamData.status === "fulfilled" ? teamData.value.roster : 0,
      feedError: feed.status === "rejected" ? feed.reason instanceof Error ? feed.reason.message : String(feed.reason) : void 0,
      teamDataError: teamData.status === "rejected" ? teamData.reason instanceof Error ? teamData.reason.message : String(teamData.reason) : void 0
    };
  }));
  return results.map((result, index2) => result.status === "fulfilled" ? { ...result.value, ok: true } : { teamCode: codes[index2], count: 0, games: 0, roster: 0, ok: false, error: result.reason instanceof Error ? result.reason.message : "Unknown error" });
}

// server/officialDashboardCache.ts
function createTimedLoader(ttlMs, load) {
  const entries = /* @__PURE__ */ new Map();
  return async (key) => {
    const now = Date.now();
    const existing = entries.get(key);
    if (existing && existing.expiresAt > now) {
      if (existing.pending) return existing.pending;
      if (existing.value !== void 0) return existing.value;
    }
    const pending = load(key).then((value) => {
      entries.set(key, { value, expiresAt: Date.now() + ttlMs });
      return value;
    }).catch((error) => {
      entries.delete(key);
      throw error;
    });
    entries.set(key, { pending, expiresAt: now + ttlMs });
    return pending;
  };
}
var loadTeamSnapshot = createTimedLoader(12e3, async (key) => {
  const [teamCode, skipGameUrl, forceLastGame, rosterMode] = key.split("|");
  return getOfficialTeamSnapshot(teamCode, skipGameUrl || void 0, forceLastGame === "last", void 0, rosterMode === "roster");
});
var loadLeagueSummary = createTimedLoader(12e3, async () => getOfficialLeagueDashboardSummary());
var loadLatestResult = createTimedLoader(12e3, async (teamCode) => getOfficialLatestResult(teamCode));
var loadLeagueCalendar = createTimedLoader(45e3, async (teamCode) => getOfficialLeagueCalendar(teamCode));
function getCachedOfficialTeamSnapshot(teamCode, skipGameUrl, forceLastGame = false, includeRoster = true) {
  return loadTeamSnapshot(`${teamCode.toUpperCase()}|${skipGameUrl ?? ""}|${forceLastGame ? "last" : "auto"}|${includeRoster ? "roster" : "light"}`);
}
function getCachedOfficialLeagueDashboardSummary() {
  return loadLeagueSummary("summary");
}
function getCachedOfficialLatestResult(teamCode) {
  return loadLatestResult(teamCode.toUpperCase());
}
function getCachedOfficialLeagueCalendar(teamCode) {
  return loadLeagueCalendar(teamCode.toUpperCase());
}

// shared/newsSummaryFeature.ts
var NEWS_SUMMARIES_ENABLED = true;

// server/newsJapaneseSummary.ts
var MAX_ARTICLE_CHARS = 14e3;
var MIN_ARTICLE_CHARS = 280;
var ARTICLE_CACHE_TTL_MS = 15 * 60 * 1e3;
var transientArticleCache = /* @__PURE__ */ new Map();
function decodeHtml(value) {
  return value.replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">");
}
function htmlToText(value) {
  return decodeHtml(value.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ").replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
}
function extractOfficialArticleText(html) {
  const article = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1] ?? html.match(/<(?:main|section)\b[^>]*(?:article|content|story|body)[^>]*>([\s\S]*?)<\/(?:main|section)>/i)?.[1] ?? html;
  return htmlToText(article).slice(0, MAX_ARTICLE_CHARS);
}
async function getOfficialArticleText(item) {
  if (item.sourceKind !== "team_official" && item.sourceKind !== "nfl_official") return void 0;
  const cached2 = transientArticleCache.get(item.sourceUrl);
  if (cached2 && cached2.expiresAt > Date.now()) return cached2.text;
  const response = await fetch(item.sourceUrl, {
    headers: {
      "user-agent": "NFLFanHubJapan/1.0 (official-news-summary)",
      accept: "text/html,application/xhtml+xml"
    },
    signal: AbortSignal.timeout(15e3)
  });
  if (!response.ok) return void 0;
  const articleText = extractOfficialArticleText(await response.text());
  if (articleText.length < MIN_ARTICLE_CHARS) return void 0;
  transientArticleCache.set(item.sourceUrl, { text: articleText, expiresAt: Date.now() + ARTICLE_CACHE_TTL_MS });
  return articleText;
}

// server/geminiSummary.ts
var LENGTH_PLANS = {
  article: { min: 350, max: 450, paragraphs: "2 or 3" },
  brief: { min: 100, max: 220, paragraphs: "1 or 2" }
};
var MAX_SOURCE_CHARS = { article: 9e3, brief: 1200 };
var META_PHRASES = /についての記事|を掲載して|を分析して(?:いる|います)|のレビュー|この記事では|本記事は|記事によると|と報じている記事/;
var GLOSSARY = `- Out \u2192 \u6B20\u5834 / Doubtful \u2192 \u51FA\u5834\u306F\u53B3\u3057\u3044 / Questionable \u2192 \u51FA\u5834\u5FAE\u5999 / Limited (practice) \u2192 \u7DF4\u7FD2\u306B\u9650\u5B9A\u53C2\u52A0 / DNP \u2192 \u7DF4\u7FD2\u4E0D\u53C2\u52A0 / Full \u2192 \u5168\u4F53\u7DF4\u7FD2\u306B\u53C2\u52A0
- Injured Reserve (IR) \u2192 \u6545\u969C\u8005\u30EA\u30B9\u30C8\uFF08IR\uFF09 / Practice Squad \u2192 \u30D7\u30E9\u30AF\u30C6\u30A3\u30B9\u30FB\u30B9\u30AF\u30EF\u30C3\u30C9 / PUP \u2192 PUP\u30EA\u30B9\u30C8 / Waived \u2192 \u30A6\u30A7\u30FC\u30D0\u30FC\u516C\u793A / Released \u2192 \u89E3\u96C7 / Signed \u2192 \u5951\u7D04
- Positions stay as abbreviations: QB, RB, WR, TE, OL, DL, EDGE, LB, CB, S, K, P
- Keep players' and coaches' names in their original English spelling (e.g. Patrick Mahomes). Team names may be written in katakana nicknames (e.g. \u30C1\u30FC\u30D5\u30B9, \u30DA\u30A4\u30C8\u30EA\u30AA\u30C3\u30C4).
- Down & distance, yards, scores and records must stay as numbers exactly as written in the source (e.g. 3rd&7, 28\u30E4\u30FC\u30C9, 24-17, 6\u52DD3\u6557).`;
async function resolveSummarySource(item) {
  const articleText = await getOfficialArticleText(item).catch(() => void 0);
  if (articleText) return { kind: "article", text: articleText.slice(0, MAX_SOURCE_CHARS.article) };
  const brief = item.summary?.trim();
  if (brief && brief.length >= 40) return { kind: "brief", text: brief.slice(0, MAX_SOURCE_CHARS.brief) };
  return null;
}
function buildSummaryPrompt(title, source, feedback) {
  const plan = LENGTH_PLANS[source.kind];
  const sourceLabel = source.kind === "article" ? "Full article text" : "Short RSS description (the full article is not available)";
  return `You are a professional NFL analyst writing for passionate Japanese NFL fans.
Write a Japanese summary of the article below.

[Accuracy rules \u2014 most important]
- Use ONLY facts stated in the source text. Never add statistics, quotes, injuries, scores, dates or opinions that are not in the source, and never guess.
- If the source is short, write a short summary. Do not pad it with general background or speculation.
- Keep every number, player name and team exactly as in the source.

[Content rules]
- Lead with the most important news (who / what / result), then supporting details, then the impact or what comes next if the source states it.
- DO NOT write meta-introductions or table-of-contents phrases such as "\u301C\u306B\u3064\u3044\u3066\u306E\u8A18\u4E8B", "\u301C\u3092\u63B2\u8F09\u3057\u3066\u3044\u308B", "\u301C\u3092\u5206\u6790\u3057\u3066\u3044\u308B", "\u3053\u306E\u8A18\u4E8B\u3067\u306F" or "\u301C\u306E\u30EC\u30D3\u30E5\u30FC". Describe the facts directly.

[Terminology]
${GLOSSARY}

[Format]
- Length: ${plan.min} to ${plan.max} Japanese characters.
- ${plan.paragraphs} paragraphs separated by a blank line (\\n\\n). Cohesive prose, no bullet points, no headings.
- Natural Japanese in the polite-neutral news style (\u3067\u3042\u308B\u8ABF or \u3067\u3059\u30FB\u307E\u3059\u8ABF, but consistent).
${feedback ? `
[Fix the previous attempt]
${feedback}
` : ""}
Article Title: ${title}
${sourceLabel}:
${source.text}`;
}
function checkSummaryQuality(summary, kind) {
  const plan = LENGTH_PLANS[kind];
  const text4 = summary.trim();
  const japaneseChars = (text4.match(/[぀-ヿ一-鿿]/g) ?? []).length;
  if (japaneseChars < text4.length * 0.3) return "The summary must be written in Japanese.";
  if (META_PHRASES.test(text4)) return "Remove meta phrases that describe the article itself; state the facts directly.";
  if (text4.length < plan.min * 0.6) return `The summary is too short. Write about ${plan.min} to ${plan.max} Japanese characters using only facts from the source.`;
  if (text4.length > plan.max * 1.5) return `The summary is too long. Keep it within ${plan.max} Japanese characters.`;
  return null;
}
async function requestGeminiSummary(apiKey, prompt, kind) {
  const model = "gemini-3.6-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(45e3),
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: "application/json",
            responseSchema: {
              type: "OBJECT",
              properties: {
                japaneseSummary: {
                  type: "STRING",
                  description: kind === "article" ? "\u8A18\u4E8B\u672C\u6587\u306E\u4E8B\u5B9F\u3060\u3051\u3067\u66F8\u3044\u305F350\u301C450\u5B57\u306E\u65E5\u672C\u8A9E\u8981\u7D04\u30022\u301C3\u6BB5\u843D\uFF08\u7A7A\u884C\u533A\u5207\u308A\uFF09" : "\u7D39\u4ECB\u6587\u306E\u4E8B\u5B9F\u3060\u3051\u3067\u66F8\u3044\u305F100\u301C220\u5B57\u306E\u65E5\u672C\u8A9E\u8981\u7D04\u30021\u301C2\u6BB5\u843D\uFF08\u7A7A\u884C\u533A\u5207\u308A\uFF09"
                }
              },
              required: ["japaneseSummary"]
            },
            temperature: 0.2,
            // 思考に使うトークンも含むため余裕を持たせる
            maxOutputTokens: 2048,
            // 少しだけ考えさせて、事実の取り違えや抜けを減らす
            thinkingConfig: {
              thinkingBudget: 512
            }
          }
        })
      });
      if (response.status === 503 && attempt === 1) {
        console.warn(`[Gemini API] 503 high demand on attempt 1. Retrying in 2s...`);
        await new Promise((res) => setTimeout(res, 2e3));
        continue;
      }
      if (!response.ok) {
        const errText = await response.text();
        console.warn(`[Gemini API] ${model} returned ${response.status}: ${errText}`);
        return null;
      }
      const data = await response.json();
      const parts = data?.candidates?.[0]?.content?.parts ?? [];
      const contentText = parts.filter((part) => !part.thought && part.text).map((part) => part.text).join("");
      if (!contentText) return null;
      let cleaned = contentText.trim();
      if (cleaned.startsWith("```json")) {
        cleaned = cleaned.replace(/^```json\s*/, "").replace(/\s*```$/, "");
      } else if (cleaned.startsWith("```")) {
        cleaned = cleaned.replace(/^```\s*/, "").replace(/\s*```$/, "");
      }
      const parsed = JSON.parse(cleaned);
      return parsed.japaneseSummary?.trim() || null;
    } catch (error) {
      console.warn(`[Gemini API] Error on attempt ${attempt}:`, error instanceof Error ? error.message : error);
    }
  }
  return null;
}
async function generateBilingualSummary(item) {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    console.warn("[Gemini API] GEMINI_API_KEY is not set.");
    return null;
  }
  const source = await resolveSummarySource(item);
  if (!source) return null;
  let summary = await requestGeminiSummary(apiKey, buildSummaryPrompt(item.title, source), source.kind);
  if (!summary) return null;
  const problem = checkSummaryQuality(summary, source.kind);
  if (problem) {
    const retried = await requestGeminiSummary(apiKey, buildSummaryPrompt(item.title, source, problem), source.kind);
    if (retried && !checkSummaryQuality(retried, source.kind)) summary = retried;
  }
  return { japaneseSummary: summary, englishSummary: "" };
}

// server/routers.ts
import { z as z4 } from "zod";
import { TRPCError as TRPCError3 } from "@trpc/server";

// server/atlasData.ts
import fs from "fs";
import path from "path";

// server/storage.ts
function getForgeConfig() {
  const forgeUrl = ENV.forgeApiUrl;
  const forgeKey = ENV.forgeApiKey;
  if (!forgeUrl || !forgeKey) {
    throw new Error(
      "Storage config missing: set BUILT_IN_FORGE_API_URL and BUILT_IN_FORGE_API_KEY"
    );
  }
  return { forgeUrl: forgeUrl.replace(/\/+$/, ""), forgeKey };
}
function normalizeKey(relKey) {
  return relKey.replace(/^\/+/, "");
}
async function storageGetSignedUrl(relKey) {
  const { forgeUrl, forgeKey } = getForgeConfig();
  const key = normalizeKey(relKey);
  const getUrl = new URL("v1/storage/presign/get", forgeUrl + "/");
  getUrl.searchParams.set("path", key);
  const resp = await fetch(getUrl, {
    headers: { Authorization: `Bearer ${forgeKey}` }
  });
  if (!resp.ok) {
    const msg = await resp.text().catch(() => resp.statusText);
    throw new Error(`Storage signed URL failed (${resp.status}): ${msg}`);
  }
  const { url } = await resp.json();
  return url;
}

// server/atlasData.ts
var cache = /* @__PURE__ */ new Map();
var inFlight = /* @__PURE__ */ new Map();
var NFLVERSE_RELEASES = "https://github.com/nflverse/nflverse-data/releases/download";
var currentSeason2 = Math.max(2025, nflSeasonFor());
var USER_AGENT = "NFL-Fan-Hub-Japan-Atlas/1.0";
var OTC_FETCH_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
};
var HISTORIC_ROSTER_KEY = "atlas-historic-roster-index_ccf81874.json";
var POSITION_ORDER = ["QB", "RB", "WR", "TE", "OL", "DL", "LB", "DB", "K", "P", "LS"];
var CACHE_TTL = {
  roster: 12 * 60 * 60 * 1e3,
  players: 12 * 60 * 60 * 1e3,
  teams: 6 * 60 * 60 * 1e3,
  history: 7 * 24 * 60 * 60 * 1e3,
  stats: 12 * 60 * 60 * 1e3,
  contracts: 24 * 60 * 60 * 1e3
};
var teamAliases = {
  ARZ: "ARI",
  AZ: "ARI",
  BLT: "BAL",
  JAC: "JAX",
  LA: "LAR",
  OAK: "LV",
  SD: "LAC",
  STL: "LAR",
  WFT: "WAS",
  WSH: "WAS"
};
var fallbackTeamNames = {
  ARI: "Arizona Cardinals",
  ATL: "Atlanta Falcons",
  BAL: "Baltimore Ravens",
  BUF: "Buffalo Bills",
  CAR: "Carolina Panthers",
  CHI: "Chicago Bears",
  CIN: "Cincinnati Bengals",
  CLE: "Cleveland Browns",
  DAL: "Dallas Cowboys",
  DEN: "Denver Broncos",
  DET: "Detroit Lions",
  GB: "Green Bay Packers",
  HOU: "Houston Texans",
  IND: "Indianapolis Colts",
  JAX: "Jacksonville Jaguars",
  KC: "Kansas City Chiefs",
  LAC: "Los Angeles Chargers",
  LAR: "Los Angeles Rams",
  LV: "Las Vegas Raiders",
  MIA: "Miami Dolphins",
  MIN: "Minnesota Vikings",
  NE: "New England Patriots",
  NO: "New Orleans Saints",
  NYG: "New York Giants",
  NYJ: "New York Jets",
  PHI: "Philadelphia Eagles",
  PIT: "Pittsburgh Steelers",
  SEA: "Seattle Seahawks",
  SF: "San Francisco 49ers",
  TB: "Tampa Bay Buccaneers",
  TEN: "Tennessee Titans",
  WAS: "Washington Commanders"
};
async function cached(key, ttl, load) {
  const existing = cache.get(key);
  if (existing && existing.expiresAt > Date.now()) return existing.value;
  const pending = inFlight.get(key);
  if (pending) return pending;
  const request = load().then((value) => {
    cache.set(key, { value, expiresAt: Date.now() + ttl });
    return value;
  }).finally(() => inFlight.delete(key));
  inFlight.set(key, request);
  return request;
}
function parseAtlasCsv(input) {
  const rows = [];
  let row = [];
  let field3 = "";
  let quoted = false;
  const finishField = () => {
    row.push(field3);
    field3 = "";
  };
  const finishRow = () => {
    finishField();
    if (row.some((value) => value.length > 0)) rows.push(row);
    row = [];
  };
  for (let index2 = 0; index2 < input.length; index2 += 1) {
    const character = input[index2];
    const next = input[index2 + 1];
    if (character === '"') {
      if (quoted && next === '"') {
        field3 += '"';
        index2 += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === "," && !quoted) {
      finishField();
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && next === "\n") index2 += 1;
      finishRow();
    } else {
      field3 += character;
    }
  }
  if (field3.length || row.length) finishRow();
  const [header, ...records] = rows;
  if (!header) return [];
  const headers = header.map((value) => value.replace(/^\uFEFF/, "").trim());
  return records.map((record) => Object.fromEntries(headers.map((key, index2) => [key, (record[index2] ?? "").trim()])));
}
function normalizeAtlasText(value) {
  return (value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}
function atlasPositionGroup(position) {
  if (position === "QB") return "QB";
  if (["RB", "FB"].includes(position)) return "RB";
  if (position === "WR" || position === "TE") return position;
  if (["OT", "OG", "G", "C", "OL", "T"].includes(position)) return "OL";
  if (["DE", "DT", "NT", "DL", "EDGE"].includes(position)) return "DL";
  if (["ILB", "MLB", "OLB", "LB"].includes(position)) return "LB";
  if (["CB", "DB", "FS", "SS", "S", "SAF"].includes(position)) return "DB";
  return position;
}
function number(value) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}
function playerName(row) {
  return row.display_name || row.full_name || [row.first_name, row.last_name].filter(Boolean).join(" ") || "Unknown player";
}
async function fetchCsv(url) {
  const response = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
  if (!response.ok) throw new Error(`ATLAS data source returned ${response.status}`);
  return parseAtlasCsv(await response.text());
}
async function masterPlayers() {
  return cached("atlas:players", CACHE_TTL.players, () => fetchCsv(`${NFLVERSE_RELEASES}/players/players.csv`));
}
async function rosterForSeason(season) {
  return cached(`atlas:roster:${season}`, CACHE_TTL.roster, () => fetchCsv(`${NFLVERSE_RELEASES}/rosters/roster_${season}.csv`));
}
async function currentRoster() {
  return cached("atlas:current-roster", CACHE_TTL.roster, async () => {
    try {
      return await rosterForSeason(currentSeason2);
    } catch {
      return rosterForSeason(currentSeason2 - 1);
    }
  });
}
async function teamDirectory() {
  return cached("atlas:teams", CACHE_TTL.teams, async () => {
    try {
      const response = await fetch("https://site.api.espn.com/apis/site/v2/sports/football/nfl/teams", { headers: { "User-Agent": USER_AGENT } });
      if (!response.ok) throw new Error(`ESPN teams returned ${response.status}`);
      const payload = await response.json();
      const entries = payload.sports?.[0]?.leagues?.[0]?.teams ?? [];
      const directory = /* @__PURE__ */ new Map();
      entries.forEach(({ team }) => {
        const abbreviation = String(team?.abbreviation ?? "");
        if (!abbreviation) return;
        const logos = Array.isArray(team?.logos) ? team.logos : [];
        directory.set(abbreviation, {
          abbreviation,
          name: String(team?.displayName ?? fallbackTeamNames[abbreviation] ?? abbreviation),
          color: `#${String(team?.color ?? "142033")}`,
          logo: logos.find((logo) => logo.rel?.includes("default"))?.href
        });
      });
      return directory;
    } catch {
      return new Map(Object.entries(fallbackTeamNames).map(([abbreviation, name]) => [abbreviation, { abbreviation, name, color: "#142033" }]));
    }
  });
}
function teamFor(code, directory) {
  const normalizedCode = teamAliases[code ?? ""] ?? code ?? "FA";
  return directory.get(normalizedCode) ?? {
    abbreviation: normalizedCode,
    name: normalizedCode === "FA" ? "Free Agent" : fallbackTeamNames[normalizedCode] ?? normalizedCode,
    color: "#142033"
  };
}
async function historicRosterIndex() {
  return cached("atlas:historic-roster-index", CACHE_TTL.history, async () => {
    try {
      const url = await storageGetSignedUrl(HISTORIC_ROSTER_KEY);
      const response = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
      if (!response.ok) throw new Error(`Historic roster index returned ${response.status}`);
      const value = await response.json();
      if (!value.coverage || !value.players) throw new Error("Historic roster index is incomplete");
      return value;
    } catch {
      return null;
    }
  });
}
var hallFallback = [
  ["Drew Brees", 2026],
  ["Larry Fitzgerald", 2026],
  ["Adam Vinatieri", 2026],
  ["Antonio Gates", 2025],
  ["Julius Peppers", 2024],
  ["Peyton Manning", 2021],
  ["Calvin Johnson", 2021],
  ["Troy Polamalu", 2020],
  ["Ed Reed", 2019],
  ["Ray Lewis", 2018],
  ["Randy Moss", 2018],
  ["LaDainian Tomlinson", 2017],
  ["Kurt Warner", 2017],
  ["Brett Favre", 2016],
  ["Jerome Bettis", 2015],
  ["Michael Strahan", 2014],
  ["Larry Allen", 2013],
  ["Deion Sanders", 2011],
  ["Jerry Rice", 2010],
  ["Emmitt Smith", 2010],
  ["Bruce Smith", 2009],
  ["Troy Aikman", 2006],
  ["Reggie White", 2006],
  ["Steve Young", 2005],
  ["Dan Marino", 2005],
  ["Barry Sanders", 2004],
  ["John Elway", 2004],
  ["Marcus Allen", 2003],
  ["Jim Kelly", 2002],
  ["Joe Montana", 2e3],
  ["Lawrence Taylor", 1999],
  ["Dan Fouts", 1993]
];
function cleanHallName(value) {
  const sortName = value.match(/\{\{sortname\|([^|}]+)\|([^|}]+)(?:\|[^}]*)?\}\}/i);
  if (sortName) return `${sortName[1]} ${sortName[2]}`.replace(/\s+/g, " ").trim();
  const linkedName = value.match(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/);
  if (linkedName) return (linkedName[2] || linkedName[1]).replace(/\s*\([^)]*\)/g, "").trim();
  return value.replace(/\{\{[^}]+\}\}|\[\[[^\]]+\]\]|<[^>]+>|\*+|\^.*|\[\d+\]/g, "").replace(/\s+/g, " ").trim();
}
function hallFallbackMap() {
  return new Map(hallFallback.map(([name, year]) => [normalizeAtlasText(name), year]));
}
async function hallOfFameYears() {
  return cached("atlas:hall-of-fame", CACHE_TTL.history, async () => {
    const fallback = hallFallbackMap();
    try {
      const response = await fetch("https://en.wikipedia.org/w/api.php?action=parse&page=List_of_Pro_Football_Hall_of_Fame_inductees&prop=wikitext&format=json&origin=*", { headers: { "User-Agent": USER_AGENT } });
      if (!response.ok) return fallback;
      const payload = await response.json();
      const values = payload.parse?.wikitext?.["*"] ?? "";
      values.split(/\n\|-/).forEach((row) => {
        const columns = row.split("||");
        const year = columns[1]?.match(/\b(19|20)\d{2}\b/)?.[0];
        const role = columns[2]?.replace(/\[\[[^\]]+\]\]/g, "").toLowerCase() ?? "";
        const name = cleanHallName(columns[0] ?? "");
        if (year && name && !/(coach|owner|general manager|commissioner|administrator|personnel|executive|contributor|official|founder|president)/.test(role)) fallback.set(normalizeAtlasText(name), Number(year));
      });
      return fallback;
    } catch {
      return fallback;
    }
  });
}
async function hallOfFameYear(name) {
  return (await hallOfFameYears()).get(normalizeAtlasText(name)) ?? null;
}
function latestRosterByPlayer(rows) {
  const latest = /* @__PURE__ */ new Map();
  rows.forEach((row) => {
    if (!row.gsis_id) return;
    const previous = latest.get(row.gsis_id);
    if (!previous || number(row.week) >= number(previous.week)) latest.set(row.gsis_id, row);
  });
  return latest;
}
function searchResult(master, roster, directory) {
  const isCurrent = Boolean(roster);
  return {
    id: master.gsis_id || roster?.gsis_id || "",
    name: playerName(master),
    position: roster?.position || master.position || "\u2014",
    number: roster?.jersey_number || master.jersey_number || "\u2014",
    headshot: roster?.headshot_url || master.headshot || "",
    rosterStatus: isCurrent ? "current" : "past",
    lastSeason: isCurrent ? currentSeason2 : number(master.last_season) || null,
    team: teamFor(roster?.team || master.latest_team, directory)
  };
}
async function searchUniverse() {
  return cached("atlas:search-universe", CACHE_TTL.players, async () => {
    const [masters, rosterRows, directory] = await Promise.all([masterPlayers(), currentRoster(), teamDirectory()]);
    const current = latestRosterByPlayer(rosterRows);
    const masterById = new Map(masters.filter((row) => row.gsis_id).map((row) => [row.gsis_id, row]));
    const active = Array.from(current.values()).map((roster) => searchResult(masterById.get(roster.gsis_id) ?? roster, roster, directory)).filter((player) => player.id && player.name !== "Unknown player").sort((left, right) => left.name.localeCompare(right.name));
    return { active, current, masterById, directory };
  });
}
async function atlasFilters(team) {
  const { active, directory } = await searchUniverse();
  const teams = Array.from(new Set(active.map((player) => player.team.abbreviation))).map((code) => teamFor(code, directory)).sort((left, right) => left.name.localeCompare(right.name));
  const positionsByTeam = Object.fromEntries(teams.map(({ abbreviation }) => {
    const available = new Set(active.filter((player) => player.team.abbreviation === abbreviation).map((player) => atlasPositionGroup(player.position)));
    return [abbreviation, POSITION_ORDER.filter((position) => available.has(position))];
  }));
  const availablePositions = new Set(team ? positionsByTeam[team] ?? [] : active.map((player) => atlasPositionGroup(player.position)));
  const positions = POSITION_ORDER.filter((position) => availablePositions.has(position));
  return { teams, positions, positionsByTeam, season: currentSeason2 };
}
async function atlasSearchSuggestions(query) {
  const term = normalizeAtlasText(query);
  if (term.length < 2) return { players: [] };
  const { active } = await searchUniverse();
  const players = active.filter((player) => normalizeAtlasText(player.name).includes(term)).sort((left, right) => Number(!normalizeAtlasText(left.name).startsWith(term)) - Number(!normalizeAtlasText(right.name).startsWith(term)) || left.name.localeCompare(right.name));
  return { players };
}
async function atlasSearch(query) {
  const term = normalizeAtlasText(query);
  if (term.length < 2) return { players: [], updatedAt: (/* @__PURE__ */ new Date()).toISOString() };
  const { active, current, masterById, directory } = await searchUniverse();
  const currentMatches = active.filter((player) => normalizeAtlasText(player.name).includes(term));
  const historicMatches = Array.from(masterById.values()).filter((player) => !current.has(player.gsis_id) && Boolean(player.last_season)).filter((player) => normalizeAtlasText(playerName(player)).includes(term)).map((player) => searchResult(player, void 0, directory));
  const players = [...currentMatches, ...historicMatches].sort((left, right) => {
    const statusOrder = left.rosterStatus === right.rosterStatus ? 0 : left.rosterStatus === "current" ? -1 : 1;
    const startingOrder = Number(!normalizeAtlasText(left.name).startsWith(term)) - Number(!normalizeAtlasText(right.name).startsWith(term));
    return statusOrder || startingOrder || left.name.localeCompare(right.name);
  }).slice(0, 16);
  return { players, updatedAt: (/* @__PURE__ */ new Date()).toISOString() };
}
function gameBookNameParts(name) {
  const parts = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
  const compact = parts.join("");
  return { compact, initial: parts[0]?.[0] ?? "", surname: parts.at(-1) ?? "" };
}
function resolveAtlasGameBookPlayerId(abbreviatedName, candidates) {
  const target = gameBookNameParts(abbreviatedName);
  const matches = candidates.filter((candidate) => {
    const candidateParts = gameBookNameParts(candidate.name);
    return candidateParts.initial === target.initial && candidateParts.surname === target.surname;
  });
  return matches.length === 1 ? matches[0].id : null;
}
async function atlasResolveGameBookPlayers(entries) {
  const { active, current, masterById } = await searchUniverse();
  const byTeam = /* @__PURE__ */ new Map();
  active.forEach((player) => {
    const candidates = byTeam.get(player.team.abbreviation) ?? [];
    candidates.push({ id: player.id, name: player.name, team: player.team.abbreviation });
    byTeam.set(player.team.abbreviation, candidates);
  });
  const allPlayers = Array.from(masterById.values()).flatMap((player) => {
    const id = player.gsis_id;
    if (!id) return [];
    return [{ id, name: playerName(player), team: current.get(id)?.team || player.latest_team || "" }];
  });
  return Object.fromEntries(entries.map((entry) => {
    const teamMatch = resolveAtlasGameBookPlayerId(entry.name, byTeam.get(entry.team) ?? []);
    const uniqueMasterMatch = resolveAtlasGameBookPlayerId(entry.name, allPlayers);
    return [`${entry.team}:${entry.name}`, teamMatch ?? uniqueMasterMatch];
  }));
}
async function atlasBrowse(input) {
  const { active } = await searchUniverse();
  const jersey = input.jersey?.trim();
  const players = active.filter((player) => player.team.abbreviation === input.team).filter((player) => !input.position || atlasPositionGroup(player.position) === input.position).filter((player) => !jersey || String(player.number) === jersey).slice(0, 80);
  return { players, updatedAt: (/* @__PURE__ */ new Date()).toISOString() };
}
function ageFrom(birthDate) {
  if (!birthDate) return null;
  const birthday = new Date(birthDate);
  if (Number.isNaN(birthday.getTime())) return null;
  const now = /* @__PURE__ */ new Date();
  let age = now.getUTCFullYear() - birthday.getUTCFullYear();
  if (Date.UTC(now.getUTCFullYear(), birthday.getUTCMonth(), birthday.getUTCDate()) > Date.now()) age -= 1;
  return age;
}
function formattedBirthDate(value) {
  const match = value?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[1]}\u5E74${Number(match[2])}\u6708${Number(match[3])}\u65E5` : null;
}
function formattedHeight(value) {
  const inches = number(value);
  return inches ? `${Math.floor(inches / 12)}\u2032 ${inches % 12}\u2033` : "\u2014";
}
function draftLabel(player) {
  const year = player.draft_year || player.entry_year;
  if (!year) return "UDFA / \u30C9\u30E9\u30D5\u30C8\u5916";
  if (!player.draft_round || !player.draft_pick) return `${year}\u5E74 \u30C9\u30E9\u30D5\u30C8\u5916\uFF08UDFA\uFF09`;
  const team = player.draft_team || player.draft_club;
  return `${year}\u5E74 \xB7 Round ${player.draft_round} \xB7 Pick ${player.draft_pick}${team ? ` \xB7 ${team}` : ""}`;
}
async function atlasProfile(playerId) {
  return cached(`atlas:profile:${playerId}`, CACHE_TTL.roster, () => atlasProfileUncached(playerId));
}
async function atlasProfileUncached(playerId) {
  const { current, masterById, directory } = await searchUniverse();
  const roster = current.get(playerId);
  const master = masterById.get(playerId) ?? roster;
  if (!master) throw new Error("Player not found in ATLAS data");
  const isCurrent = Boolean(roster);
  const birthDate = roster?.birth_date || master.birth_date;
  const weight = roster?.weight || master.weight;
  return {
    profile: {
      id: playerId,
      name: playerName(master),
      position: roster?.position || master.position || "\u2014",
      number: roster?.jersey_number || master.jersey_number || "\u2014",
      age: ageFrom(birthDate),
      birthDate: formattedBirthDate(birthDate),
      displayHeight: formattedHeight(roster?.height || master.height),
      displayWeight: weight ? `${weight} lbs` : "\u2014",
      college: roster?.college || master.college_name || "\u2014",
      draft: draftLabel({ ...master, ...roster }),
      headshot: roster?.headshot_url || master.headshot || "",
      team: teamFor(roster?.team || master.latest_team, directory),
      rosterStatus: isCurrent ? "current" : "past",
      lastSeason: isCurrent ? currentSeason2 : number(master.last_season) || null
    },
    source: { provider: "NFLverse", season: currentSeason2, updatedAt: (/* @__PURE__ */ new Date()).toISOString() }
  };
}
async function atlasPlayerContext(playerId) {
  const { current, masterById, directory } = await searchUniverse();
  const roster = current.get(playerId);
  const master = masterById.get(playerId) ?? roster;
  if (!master) throw new Error("Player not found in ATLAS data");
  return { roster, master, directory };
}
function rookieSeason(master, fallback = currentSeason2) {
  return Math.max(1999, number(master.rookie_season || master.entry_year || master.draft_year) || fallback);
}
async function mapInBatches(items, size, mapper) {
  const values = [];
  for (let offset = 0; offset < items.length; offset += size) {
    values.push(...await Promise.all(items.slice(offset, offset + size).map(mapper)));
  }
  return values;
}
async function atlasCareer(playerId) {
  return cached(`atlas:career:${playerId}`, CACHE_TTL.history, () => atlasCareerUncached(playerId));
}
async function atlasCareerUncached(playerId) {
  const { roster, master, directory } = await atlasPlayerContext(playerId);
  const start = rookieSeason(master);
  const end = roster ? currentSeason2 : Math.max(start, number(master.last_season) || currentSeason2 - 1);
  const historic = await historicRosterIndex();
  const historicEntries = historic?.players[playerId] ?? {};
  const historicSeasons = Object.entries(historicEntries).map(([season, teams]) => ({ season: number(season), teams }));
  const recentStart = Math.max(historic?.coverage.endSeason ? historic.coverage.endSeason + 1 : start, start);
  const seasons = Array.from({ length: Math.max(0, end - recentStart + 1) }, (_, index2) => recentStart + index2);
  const recentSeasons = await mapInBatches(seasons, 1, async (season) => {
    try {
      const rosterRows = await rosterForSeason(season).catch(() => []);
      const rosterTeams = rosterRows.filter((row) => row.gsis_id === playerId).map((row) => teamAliases[row.team] ?? row.team).filter(Boolean);
      let statTeams = [];
      try {
        const statRows = await fetchPlayerWeeklyOrSummary(season, playerId);
        statTeams = statRows.map((r) => teamAliases[r.recent_team || r.posteam || ""] || r.recent_team || r.posteam || teamAliases[r.team || ""] || r.team).filter(Boolean);
      } catch {
      }
      const mergedTeams = Array.from(/* @__PURE__ */ new Set([...rosterTeams, ...statTeams]));
      return { season, teams: mergedTeams };
    } catch {
      return { season, teams: [] };
    }
  });
  const bySeason = /* @__PURE__ */ new Map();
  [...historicSeasons, ...recentSeasons].forEach((entry) => {
    if (entry.teams.length) bySeason.set(entry.season, Array.from(new Set(entry.teams)));
  });
  const timeline = Array.from(bySeason.entries()).map(([season, teams]) => ({ season, teams })).sort((left, right) => right.season - left.season);
  const spans = [];
  timeline.forEach((entry) => {
    const previous = spans.at(-1);
    const normalizedTeams = entry.teams.map((team) => teamFor(team, directory));
    const normalizedKey = normalizedTeams.map((t2) => t2.abbreviation).sort().join("|");
    const prevKey = previous?.teams.map((t2) => t2.abbreviation).sort().join("|");
    if (previous && prevKey === normalizedKey && previous.startSeason === entry.season + 1) {
      previous.startSeason = entry.season;
      return;
    }
    spans.push({ startSeason: entry.season, endSeason: entry.season, teams: normalizedTeams });
  });
  return {
    spans,
    hallOfFameYear: await hallOfFameYear(playerName(master)),
    source: {
      provider: "NFLverse roster data",
      updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
      teamHistoryCoverage: {
        availableFrom: historic?.coverage.startSeason ?? start,
        unavailableBefore: historic && start < historic.coverage.startSeason ? { startSeason: start, endSeason: historic.coverage.startSeason - 1 } : null
      }
    }
  };
}
function awardText(item) {
  if (typeof item === "string") return item.trim() || null;
  if (!item || typeof item !== "object") return null;
  const record = item;
  const name = typeof record.name === "string" ? record.name : typeof record.description === "string" ? record.description : "";
  const season = typeof record.season === "number" ? String(record.season) : typeof record.year === "number" ? String(record.year) : "";
  return name ? `${season ? `${season} \xB7 ` : ""}${name}` : null;
}
async function espnAwards(espnId) {
  if (!espnId) return [];
  try {
    const headers = { "User-Agent": USER_AGENT };
    const [profileResponse, collectionResponse] = await Promise.all([
      fetch(`https://site.web.api.espn.com/apis/common/v3/sports/football/nfl/athletes/${espnId}`, { headers }),
      fetch(`https://sports.core.api.espn.com/v2/sports/football/leagues/nfl/athletes/${espnId}/awards?lang=en&region=us`, { headers })
    ]);
    const profile = profileResponse.ok ? await profileResponse.json() : {};
    const athlete = profile.athlete ?? profile;
    const inlineAwards = Array.isArray(athlete.awards) ? athlete.awards : Array.isArray(profile.awards) ? profile.awards : [];
    const collection = collectionResponse.ok ? await collectionResponse.json() : {};
    const references = (collection.items ?? []).map((item) => item.$ref).filter((reference) => Boolean(reference)).slice(0, 24);
    const detailedAwards = await Promise.all(references.map(async (reference) => {
      try {
        const response = await fetch(reference.replace("http://", "https://"), { headers });
        if (!response.ok) return null;
        const award = await response.json();
        const season = reference.match(/\/seasons\/(\d{4})\//)?.[1];
        return award.name || award.description ? `${season ? `${season} \xB7 ` : ""}${award.name ?? award.description}` : null;
      } catch {
        return null;
      }
    }));
    return Array.from(new Set([...inlineAwards.map(awardText), ...detailedAwards].filter((item) => Boolean(item)))).slice(0, 20);
  } catch {
    return [];
  }
}
async function atlasAwards(playerId) {
  const { roster, master } = await atlasPlayerContext(playerId);
  const awards = await espnAwards(master.espn_id || roster?.espn_id);
  const inductionYear = await hallOfFameYear(playerName(master));
  if (inductionYear) awards.unshift(`${inductionYear} \xB7 Pro Football Hall of Fame`);
  return { awards: Array.from(new Set(awards)), source: { provider: "ESPN / Pro Football Hall of Fame", updatedAt: (/* @__PURE__ */ new Date()).toISOString() } };
}
var sum = (rows, sources) => rows.reduce((total, row) => total + sources.reduce((rowTotal, source) => rowTotal + number(row[source]), 0), 0);
var ratio = (rows, numerator, denominator, percent = false) => {
  const divisor = sum(rows, denominator);
  return divisor ? Number((sum(rows, numerator) / divisor * (percent ? 100 : 1)).toFixed(percent ? 1 : 2)) : 0;
};
var weightedAverage = (rows, value, weight) => {
  const totalWeight = sum(rows, [weight]);
  return totalWeight ? Number((rows.reduce((total, row) => total + number(row[value]) * number(row[weight]), 0) / totalWeight).toFixed(2)) : 0;
};
var gameCount = (rows) => rows.some((row) => row.game_id || row.week) ? new Set(rows.map((row) => row.game_id || `${row.season}-${row.week}-${row.recent_team || row.posteam || row.team}`)).size : sum(rows, ["games"]);
var maxValue = (rows, sources) => Math.max(0, ...rows.flatMap((row) => sources.map((source) => number(row[source]))));
var passerRating = (rows) => {
  const attempts = sum(rows, ["attempts"]);
  if (!attempts) return 0;
  const bounded = (value) => Math.max(0, Math.min(2.375, value));
  const completions = sum(rows, ["completions"]);
  const yards = sum(rows, ["passing_yards"]);
  const touchdowns = sum(rows, ["passing_tds"]);
  const interceptions = sum(rows, ["passing_interceptions"]);
  return Number(((bounded((completions / attempts - 0.3) * 5) + bounded((yards / attempts - 3) * 0.25) + bounded(touchdowns / attempts * 20) + bounded(2.375 - interceptions / attempts * 25)) / 6 * 100).toFixed(1));
};
var fgRange = (bucket) => (rows) => {
  const made = sum(rows, [`fg_made_${bucket}`]);
  const attempts = made + sum(rows, [`fg_missed_${bucket}`, `fg_blocked_${bucket}`]);
  return attempts ? `${made}/${attempts}` : "\u2014";
};
var gameColumn = { key: "games", label: "GP", calculate: gameCount };
var statColumnsByPosition = {
  QB: [gameColumn, { key: "completionPct", label: "CMP%", calculate: (rows) => ratio(rows, ["completions"], ["attempts"], true) }, { key: "passingYards", label: "PASS YDS", sources: ["passing_yards"] }, { key: "yardsPerAttempt", label: "YPA", calculate: (rows) => ratio(rows, ["passing_yards"], ["attempts"]) }, { key: "passingTds", label: "TD", sources: ["passing_tds"] }, { key: "interceptions", label: "INT", sources: ["passing_interceptions"] }, { key: "passerRating", label: "RATING", calculate: passerRating }, { key: "sacks", label: "SACKED", sources: ["sacks_suffered"] }, { key: "rushingYards", label: "RUSH YDS", sources: ["rushing_yards"] }, { key: "rushingTds", label: "RUSH TD", sources: ["rushing_tds"] }, { key: "cpoe", label: "CPOE", calculate: (rows) => weightedAverage(rows, "passing_cpoe", "attempts") }],
  RB: [gameColumn, { key: "carries", label: "ATT", sources: ["carries"] }, { key: "rushingYards", label: "RUSH YDS", sources: ["rushing_yards"] }, { key: "yardsPerCarry", label: "YPC", calculate: (rows) => ratio(rows, ["rushing_yards"], ["carries"]) }, { key: "rushingTds", label: "RUSH TD", sources: ["rushing_tds"] }, { key: "receivingYards", label: "REC YDS", sources: ["receiving_yards"] }, { key: "receivingTds", label: "REC TD", sources: ["receiving_tds"] }, { key: "fumbles", label: "FUM", sources: ["rushing_fumbles", "receiving_fumbles"] }, { key: "fumblesLost", label: "LOST", sources: ["rushing_fumbles_lost", "receiving_fumbles_lost"] }],
  WR: [gameColumn, { key: "receptions", label: "REC", sources: ["receptions"] }, { key: "receivingYards", label: "YDS", sources: ["receiving_yards"] }, { key: "yardsPerReception", label: "YPR", calculate: (rows) => ratio(rows, ["receiving_yards"], ["receptions"]) }, { key: "receivingTds", label: "REC TD", sources: ["receiving_tds"] }, { key: "catchPct", label: "CATCH%", calculate: (rows) => ratio(rows, ["receptions"], ["targets"], true) }, { key: "firstDowns", label: "1ST", sources: ["receiving_first_downs"] }, { key: "yac", label: "YAC", sources: ["receiving_yards_after_catch"] }],
  TE: [gameColumn, { key: "receptions", label: "REC", sources: ["receptions"] }, { key: "receivingYards", label: "YDS", sources: ["receiving_yards"] }, { key: "yardsPerReception", label: "YPR", calculate: (rows) => ratio(rows, ["receiving_yards"], ["receptions"]) }, { key: "receivingTds", label: "REC TD", sources: ["receiving_tds"] }, { key: "catchPct", label: "CATCH%", calculate: (rows) => ratio(rows, ["receptions"], ["targets"], true) }, { key: "firstDowns", label: "1ST", sources: ["receiving_first_downs"] }, { key: "yac", label: "YAC", sources: ["receiving_yards_after_catch"] }],
  OL: [gameColumn, { key: "penalties", label: "PEN", sources: ["penalties"] }, { key: "penaltyYards", label: "PEN YDS", sources: ["penalty_yards"] }],
  DL: [gameColumn, { key: "solo", label: "SOLO", sources: ["def_tackles_solo"] }, { key: "assists", label: "AST", sources: ["def_tackle_assists"] }, { key: "tfl", label: "TFL", sources: ["def_tackles_for_loss"] }, { key: "sacks", label: "SACK", sources: ["def_sacks"] }, { key: "hits", label: "QB HIT", sources: ["def_qb_hits"] }, { key: "forcedFumbles", label: "FF", sources: ["def_fumbles_forced"] }],
  LB: [gameColumn, { key: "solo", label: "SOLO", sources: ["def_tackles_solo"] }, { key: "assists", label: "AST", sources: ["def_tackle_assists"] }, { key: "totalTackles", label: "TOTAL", sources: ["def_tackles_solo", "def_tackle_assists"] }, { key: "tfl", label: "TFL", sources: ["def_tackles_for_loss"] }, { key: "sacks", label: "SACK", sources: ["def_sacks"] }, { key: "hits", label: "QB HIT", sources: ["def_qb_hits"] }, { key: "interceptions", label: "INT", sources: ["def_interceptions"] }, { key: "forcedFumbles", label: "FF", sources: ["def_fumbles_forced"] }],
  DB: [gameColumn, { key: "passesDefended", label: "PD", sources: ["def_pass_defended"] }, { key: "interceptions", label: "INT", sources: ["def_interceptions"] }, { key: "totalTackles", label: "TOTAL", sources: ["def_tackles_solo", "def_tackle_assists"] }, { key: "tfl", label: "TFL", sources: ["def_tackles_for_loss"] }, { key: "forcedFumbles", label: "FF", sources: ["def_fumbles_forced"] }],
  K: [gameColumn, { key: "fgMade", label: "FGM", sources: ["fg_made"] }, { key: "fgAttempted", label: "FGA", sources: ["fg_att"] }, { key: "fgPct", label: "FG%", calculate: (rows) => ratio(rows, ["fg_made"], ["fg_att"], true) }, { key: "fg1to19", label: "1-19", calculate: fgRange("0_19") }, { key: "fg20to29", label: "20-29", calculate: fgRange("20_29") }, { key: "fg30to39", label: "30-39", calculate: fgRange("30_39") }, { key: "fg40to49", label: "40-49", calculate: fgRange("40_49") }, { key: "fg50plus", label: "50+", calculate: (rows) => `${sum(rows, ["fg_made_50_59", "fg_made_60_"])}/${sum(rows, ["fg_made_50_59", "fg_made_60_", "fg_missed_50_59", "fg_missed_60_", "fg_blocked_50_59", "fg_blocked_60_"]) || "\u2014"}` }, { key: "fgLong", label: "LONG", calculate: (rows) => maxValue(rows, ["fg_long"]) }, { key: "patMade", label: "XPM", sources: ["pat_made"] }, { key: "patAttempted", label: "XPA", sources: ["pat_att"] }, { key: "patPct", label: "XP%", calculate: (rows) => ratio(rows, ["pat_made"], ["pat_att"], true) }],
  P: [gameColumn, { key: "punts", label: "PUNTS", sources: ["punts"] }, { key: "puntYards", label: "YDS", sources: ["punt_yards"] }, { key: "grossAvg", label: "GROSS AVG", calculate: (rows) => ratio(rows, ["punt_yards"], ["punts"]) }, { key: "netAvg", label: "NET AVG", calculate: (rows) => ratio(rows, ["punt_net_yards"], ["punts"]) }, { key: "in20", label: "IN20", sources: ["punt_inside_20"] }, { key: "in20Pct", label: "IN20%", calculate: (rows) => ratio(rows, ["punt_inside_20"], ["punts"], true) }, { key: "touchbacks", label: "TB", sources: ["punt_touchbacks"] }, { key: "fairCatches", label: "FC", sources: ["punt_fair_catches"] }, { key: "puntLong", label: "LONG", calculate: (rows) => maxValue(rows, ["punt_long"]) }, { key: "puntsBlocked", label: "BLK", sources: ["punt_blocked"] }],
  LS: [gameColumn, { key: "solo", label: "SOLO", sources: ["def_tackles_solo"] }, { key: "assists", label: "AST", sources: ["def_tackle_assists"] }, { key: "totalTackles", label: "TOTAL", sources: ["def_tackles_solo", "def_tackle_assists"] }]
};
function statPosition(position) {
  const group = atlasPositionGroup(position);
  return group in statColumnsByPosition ? group : "WR";
}
function summarizeAtlasStats(rows, playerId, position) {
  const group = statPosition(position);
  const columns = statColumnsByPosition[group];
  const bySeason = /* @__PURE__ */ new Map();
  rows.filter((row) => {
    const matchesId = row.player_id === playerId || row.gsis_id === playerId || row.passer_player_id === playerId || row.rusher_player_id === playerId || row.receiver_player_id === playerId;
    return matchesId && (!row.season_type || row.season_type === "REG");
  }).forEach((row) => {
    const season = number(row.season);
    const rawTeam = row.recent_team || row.posteam || row.team || "FA";
    const team = teamAliases[rawTeam] ?? rawTeam;
    if (!season) return;
    const teams = bySeason.get(season) ?? /* @__PURE__ */ new Map();
    teams.set(team, [...teams.get(team) ?? [], row]);
    bySeason.set(season, teams);
  });
  const valuesFor = (seasonRows) => Object.fromEntries(columns.map((column) => [column.key, column.calculate ? column.calculate(seasonRows) : sum(seasonRows, column.sources ?? [])]));
  const seasons = Array.from(bySeason.entries()).sort(([left], [right]) => right - left).flatMap(([season, teams]) => {
    const teamEntries = Array.from(teams.entries()).map(([team, seasonRows]) => {
      const minWeek = Math.min(...seasonRows.map((r) => number(r.week) || 99));
      return { team, seasonRows, minWeek };
    }).sort((a, b) => a.minWeek - b.minWeek);
    if (teamEntries.length < 2) {
      return [{
        season,
        team: teamEntries[0]?.team || "FA",
        kind: "team",
        values: valuesFor(teamEntries[0]?.seasonRows || [])
      }];
    }
    const totalRow = {
      season,
      team: "TOTAL",
      kind: "season-total",
      values: valuesFor(Array.from(teams.values()).flat())
    };
    const chronologicalReversed = [...teamEntries].reverse().map((entry) => ({
      season,
      team: entry.team,
      kind: "team",
      values: valuesFor(entry.seasonRows)
    }));
    return [totalRow, ...chronologicalReversed];
  });
  return {
    position: group,
    columns,
    seasons,
    total: valuesFor(Array.from(bySeason.values()).flatMap((teams) => Array.from(teams.values()).flat()))
  };
}
async function fetchPlayerCsvStream(url, playerId) {
  const response = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
  if (!response.ok || !response.body) throw new Error(`Status ${response.status}`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let headers = null;
  let idIndices = [];
  const rows = [];
  const parseLine = (line) => {
    const cells = [];
    let value = "";
    let quoted = false;
    for (let index2 = 0; index2 < line.length; index2 += 1) {
      const character = line[index2];
      if (character === '"') {
        if (quoted && line[index2 + 1] === '"') {
          value += '"';
          index2 += 1;
        } else quoted = !quoted;
      } else if (character === "," && !quoted) {
        cells.push(value);
        value = "";
      } else value += character;
    }
    cells.push(value);
    return cells;
  };
  const consumeLine = (line) => {
    if (!line) return;
    const cells = parseLine(line);
    if (!headers) {
      headers = cells.map((h) => h.replace(/^\uFEFF/, "").replace(/["\r\n]/g, "").trim());
      idIndices = [
        headers.indexOf("player_id"),
        headers.indexOf("gsis_id"),
        headers.indexOf("passer_player_id"),
        headers.indexOf("rusher_player_id"),
        headers.indexOf("receiver_player_id")
      ].filter((idx) => idx >= 0);
      return;
    }
    const isMatch = idIndices.some((idx) => cells[idx] === playerId);
    if (!isMatch) return;
    rows.push(Object.fromEntries(headers.map((h, i) => [h, (cells[i] ?? "").trim()])));
  };
  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (let i = 0; i < lines.length; i++) consumeLine(lines[i]);
    if (done) break;
  }
  consumeLine(buffer);
  return rows;
}
async function fetchPlayerWeeklyOrSummary(season, playerId) {
  const candidateUrls = [
    // 2025年等の最新週間ファイル (Status 200 確認済み)
    `${NFLVERSE_RELEASES}/stats_player/stats_player_week_${season}.csv`,
    // 2024年以前の週間ファイル (Adams, Mayfield 等)
    `${NFLVERSE_RELEASES}/player_stats/player_stats_${season}.csv`,
    // サブ候補
    `${NFLVERSE_RELEASES}/player_stats/stats_player_week_${season}.csv`
  ];
  for (const url of candidateUrls) {
    try {
      const rows = await fetchPlayerCsvStream(url, playerId);
      if (rows.length > 0) return rows;
    } catch {
    }
  }
  try {
    return await fetchPlayerCsvStream(`${NFLVERSE_RELEASES}/stats_player/stats_player_reg_${season}.csv`, playerId);
  } catch {
    return [];
  }
}
async function atlasStats(playerId) {
  return cached(`atlas:stats:${playerId}`, CACHE_TTL.stats, () => atlasStatsUncached(playerId));
}
async function atlasStatsUncached(playerId) {
  const { roster, master } = await atlasPlayerContext(playerId);
  const start = rookieSeason(master);
  const end = roster ? currentSeason2 : Math.max(start, number(master.last_season) || currentSeason2 - 1);
  const seasons = Array.from({ length: end - start + 1 }, (_, index2) => start + index2);
  const rows = await mapInBatches(seasons, 1, async (season) => {
    return fetchPlayerWeeklyOrSummary(season, playerId);
  });
  const rookie = number(master.rookie_season || master.entry_year || master.draft_year) || start;
  return {
    ...summarizeAtlasStats(rows.flat(), playerId, roster?.position || master.position || "WR"),
    source: {
      provider: "NFLverse player statistics",
      updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
      throughSeason: end,
      seasonStatsCoverage: {
        availableFrom: 1999,
        unavailableBefore: rookie < 1999 ? { startSeason: rookie, endSeason: 1998 } : null
      }
    }
  };
}
var contractDataCache = /* @__PURE__ */ new Map();
function contractNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
function cleanToMillions(val) {
  if (!val) return 0;
  const match = val.match(/\$?\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]+)?)/);
  if (!match || !match[1]) return 0;
  const rawNum = parseFloat(match[1].replace(/,/g, ""));
  if (isNaN(rawNum) || rawNum === 0) return 0;
  return Math.round(rawNum / 1e6 * 100) / 100;
}
function cleanToInt(val) {
  if (!val) return 0;
  const match = val.match(/\b\d+\b/);
  if (!match) return 0;
  const num = parseInt(match[0], 10);
  return isNaN(num) ? 0 : num;
}
function hasContractCharge(season) {
  return [season.cashPaid, season.capHit, season.proratedBonus, season.optionBonus, season.rosterBonus, season.workoutBonus, season.perGameRosterBonus, season.otherBonus].some((value) => contractNumber(value) > 0);
}
function contractOtherBreakdown(season) {
  return [
    { key: "workoutBonus", label: "\u30EF\u30FC\u30AF\u30A2\u30A6\u30C8", amount: contractNumber(season.workoutBonus) },
    { key: "perGameRosterBonus", label: "\u8A66\u5408\u5225\u30ED\u30B9\u30BF\u30FC", amount: contractNumber(season.perGameRosterBonus) },
    { key: "otherBonus", label: "\u305D\u306E\u4ED6\u30DC\u30FC\u30CA\u30B9", amount: contractNumber(season.otherBonus) }
  ].filter((entry) => entry.amount > 0);
}
function contractTeamName(team, directory) {
  const normalized = team.trim().toLowerCase();
  return Array.from(directory.values()).find((entry) => entry.name.toLowerCase() === normalized || entry.name.toLowerCase().endsWith(` ${normalized}`))?.name ?? team;
}
async function fetchOtcComprehensiveData(otcId, teamFallback) {
  try {
    const res = await fetch(`https://overthecap.com/player/_/${otcId}`, {
      headers: OTC_FETCH_HEADERS
    });
    if (!res.ok) return null;
    const html = await res.text();
    const tables = html.match(/<table[\s\S]*?<\/table>/gi) || [];
    if (tables.length === 0) return null;
    const t0 = tables[0] ?? "";
    const t0Rows = t0.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];
    const seasonHistory = [];
    const isMultiTierBonus = t0.includes("Option") && t0.includes("Signing") && (t0Rows[1] || "").includes("Option");
    for (let i = 0; i < t0Rows.length; i++) {
      const tr = t0Rows[i];
      const cells = (tr.match(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi) || []).map((c) => c.replace(/<[^>]+>/g, "").trim());
      if (cells.length < 3) continue;
      const yearMatch = cells[0].match(/\b(20\d{2})\b/);
      if (!yearMatch) continue;
      const yearStr = yearMatch[1];
      const pctIdx = cells.findIndex((c) => /^\d+(\.\d+)?%$/.test(c.trim()));
      let capHit = 0;
      if (pctIdx > 0) {
        capHit = cleanToMillions(cells[pctIdx - 1]);
      }
      const baseText = cells[2] || "";
      const isVoid = baseText.toLowerCase().includes("void") || cells[0].toLowerCase().includes("void");
      const baseSalary = isVoid ? 0 : cleanToMillions(baseText);
      const proratedBonus = cleanToMillions(cells[3]);
      let rosterBonus = 0;
      let optionBonus = 0;
      let guaranteed = 0;
      if (isMultiTierBonus) {
        optionBonus = cleanToMillions(cells[4]);
        rosterBonus = cleanToMillions(cells[5]);
        guaranteed = cleanToMillions(cells[7]);
      } else {
        rosterBonus = cleanToMillions(cells[4]);
        if (pctIdx >= 7) {
          optionBonus = cleanToMillions(cells[5]);
        }
        if (pctIdx >= 3) {
          for (let c = 4; c < pctIdx - 1; c++) {
            const val = cleanToMillions(cells[c]);
            if (val > guaranteed) guaranteed = val;
          }
        }
      }
      if (capHit === 0 && !isVoid) {
        capHit = Math.round((baseSalary + proratedBonus + rosterBonus + optionBonus) * 100) / 100;
      }
      if (isVoid && capHit === 0 && proratedBonus === 0 && optionBonus === 0) {
        continue;
      }
      seasonHistory.push({
        year: yearStr,
        team: teamFallback,
        baseSalary,
        proratedBonus,
        optionBonus,
        rosterBonus,
        workoutBonus: 0,
        guaranteed,
        capHit,
        cashPaid: Math.round((baseSalary + rosterBonus) * 100) / 100,
        isVoidYear: isVoid
      });
    }
    let contractHistory = [];
    let currentContract = null;
    const historyTable = tables.find((t2) => t2.includes("Contract Type") && t2.includes("Year Signed")) || tables[2];
    if (historyTable) {
      const hRows = (historyTable.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || []).slice(1);
      for (const tr of hRows) {
        const cells = (tr.match(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi) || []).map((c) => c.replace(/<[^>]+>/g, "").trim());
        if (cells.length >= 8) {
          const rowTeam = cells[0] || teamFallback;
          const contractType = cells[1] || "Contract";
          const status = cells[2] || "";
          const yearSigned = cleanToInt(cells[3]);
          const years = cleanToInt(cells[4]);
          const total = cleanToMillions(cells[5]);
          const apy = cleanToMillions(cells[6]);
          const guaranteed = cleanToMillions(cells[7]);
          const amountEarned = cleanToMillions(cells[8]);
          const entry = {
            team: rowTeam,
            type: contractType,
            status,
            yearSigned,
            years,
            total,
            apy,
            guaranteed,
            amountEarned
          };
          contractHistory.push(entry);
          if (status.toLowerCase().includes("active") || !currentContract) {
            currentContract = {
              team: rowTeam,
              yearSigned: yearSigned || null,
              endYear: yearSigned && years ? yearSigned + years - 1 : null,
              years: years || null,
              total,
              apy,
              guaranteed
            };
          }
        }
      }
    }
    return {
      currentContract,
      seasonHistory,
      contractHistory
    };
  } catch (err) {
    console.error(`[atlasContracts] Error fetching comprehensive OTC data for ${otcId}:`, err);
    return null;
  }
}
async function atlasContracts(playerId) {
  const { roster, master } = await atlasPlayerContext(playerId);
  const { directory } = await searchUniverse();
  const playerTeam = roster?.team || master?.latest_team || "FA";
  try {
    const resolvedOtcId = master?.otc_id || (playerId === "00-0026498" ? "1060" : void 0);
    let otcData = null;
    if (resolvedOtcId && resolvedOtcId !== "NA") {
      const cachedEntry = contractDataCache.get(resolvedOtcId);
      if (cachedEntry && Date.now() - cachedEntry.cachedAt < CACHE_TTL.contracts) {
        otcData = cachedEntry.data;
      } else {
        otcData = await fetchOtcComprehensiveData(resolvedOtcId, playerTeam);
        if (otcData) {
          contractDataCache.set(resolvedOtcId, { data: otcData, cachedAt: Date.now() });
        }
      }
    }
    if (otcData && otcData.currentContract) {
      const years2 = otcData.seasonHistory.map((season) => {
        const otherBreakdown = contractOtherBreakdown(season);
        return {
          ...season,
          year: Number(season.year),
          team: contractTeamName(season.team || playerTeam, directory),
          otherTotal: otherBreakdown.reduce((total, entry) => total + entry.amount, 0),
          otherBreakdown,
          isVoidYear: Boolean(season.isVoidYear)
        };
      });
      const history2 = otcData.contractHistory.slice().reverse().map((entry) => ({
        ...entry,
        team: contractTeamName(entry.team || playerTeam, directory)
      }));
      return {
        available: true,
        contract: {
          currentContract: {
            ...otcData.currentContract,
            team: contractTeamName(otcData.currentContract.team, directory)
          },
          years: years2,
          history: history2,
          noteAvailability: { incentives: false, deadMoney: false, message: "" }
        },
        source: {
          provider: "Over The Cap (Live Sync)",
          updatedAt: (/* @__PURE__ */ new Date()).toISOString()
        }
      };
    }
    const index2 = await cached("atlas:active-contract-index", CACHE_TTL.contracts, async () => {
      const filePath = path.resolve(process.cwd(), "server/data/active_contracts.json");
      const content = await fs.promises.readFile(filePath, "utf-8");
      return JSON.parse(content);
    });
    const record = index2.contracts?.[playerId];
    if (!record) {
      return {
        available: true,
        contract: null,
        source: { provider: index2.source || "NFLverse / Over The Cap", updatedAt: index2.sourceUpdatedAt || (/* @__PURE__ */ new Date()).toISOString() }
      };
    }
    const startYear = contractNumber(record.yearSigned) || null;
    const seasonHistory = [...record.seasonHistory ?? []].filter((season) => /^\d{4}$/.test(season.year) && (!startYear || Number(season.year) >= startYear)).sort((left, right) => Number(left.year) - Number(right.year));
    const lastCashYear = Math.max(0, ...seasonHistory.filter((season) => contractNumber(season.cashPaid) > 0).map((season) => Number(season.year)));
    const years = seasonHistory.filter((season) => Number(season.year) <= lastCashYear || hasContractCharge(season)).map((season) => {
      const otherBreakdown = contractOtherBreakdown(season);
      return {
        ...season,
        year: Number(season.year),
        team: contractTeamName(season.team || record.team || playerTeam, directory),
        otherTotal: otherBreakdown.reduce((total, entry) => total + entry.amount, 0),
        otherBreakdown,
        isVoidYear: Boolean(lastCashYear && Number(season.year) > lastCashYear && contractNumber(season.cashPaid) === 0)
      };
    });
    const history = [...record.contractHistory ?? []].filter((entry) => entry.yearSigned).sort((left, right) => contractNumber(right.yearSigned) - contractNumber(left.yearSigned) || contractNumber(right.total) - contractNumber(left.total)).map((entry) => ({ ...entry, team: contractTeamName(entry.team || record.team || "\u2014", directory) }));
    return {
      available: true,
      contract: {
        currentContract: {
          team: contractTeamName(record.team || playerTeam, directory),
          yearSigned: startYear,
          endYear: startYear && record.years ? startYear + record.years - 1 : null,
          years: record.years || null,
          total: contractNumber(record.total),
          apy: contractNumber(record.apy),
          guaranteed: contractNumber(record.guaranteed)
        },
        years,
        history,
        noteAvailability: { incentives: false, deadMoney: false, message: "" }
      },
      source: { provider: index2.source || "NFLverse / Over The Cap", updatedAt: index2.sourceUpdatedAt || (/* @__PURE__ */ new Date()).toISOString() }
    };
  } catch {
    return {
      available: false,
      contract: null,
      source: { provider: "NFLverse / Over The Cap", message: "\u516C\u958B\u5951\u7D04\u30A2\u30FC\u30AB\u30A4\u30D6\u3092\u73FE\u5728\u53D6\u5F97\u3067\u304D\u307E\u305B\u3093\u3002" }
    };
  }
}
function cleanupExpiredCaches() {
  const now = Date.now();
  let clearedGeneral = 0;
  let clearedContracts = 0;
  for (const [key, entry] of cache.entries()) {
    if (entry.expiresAt <= now) {
      cache.delete(key);
      clearedGeneral++;
    }
  }
  for (const [key, entry] of contractDataCache.entries()) {
    if (now - entry.cachedAt >= CACHE_TTL.contracts) {
      contractDataCache.delete(key);
      clearedContracts++;
    }
  }
  if (clearedGeneral > 0 || clearedContracts > 0) {
    console.log(`[ATLAS Memory Cleanup] Cleared expired entries: General=${clearedGeneral}, Contracts=${clearedContracts}`);
  }
}
var cleanupInterval = setInterval(cleanupExpiredCaches, 60 * 60 * 1e3);
if (cleanupInterval.unref) {
  cleanupInterval.unref();
}
searchUniverse().catch((err) => {
  console.warn("[ATLAS Warmup] Background preload failed:", err?.message || err);
});

// server/fieldlineData.ts
import { asyncBufferFromUrl, parquetReadObjects } from "hyparquet";
import { and as and3, eq as eq3, gt as gt2, inArray as inArray2, max } from "drizzle-orm";

// server/fieldlineCache.ts
var ShortLivedPromiseCache = class {
  constructor(ttlMs, maxEntries) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
  }
  entries = /* @__PURE__ */ new Map();
  clear() {
    this.entries.clear();
  }
  getOrCreate(key, create) {
    const now = Date.now();
    const cached2 = this.entries.get(key);
    if (cached2 && cached2.expiresAt > now) return cached2.value;
    const value = create().catch((error) => {
      this.entries.delete(key);
      throw error;
    });
    this.entries.set(key, { expiresAt: now + this.ttlMs, value });
    if (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest) this.entries.delete(oldest);
    }
    return value;
  }
};

// server/fieldlineData.ts
var FIELDLINE_TEAM_NAMES = {
  ARI: "Arizona Cardinals",
  ATL: "Atlanta Falcons",
  BAL: "Baltimore Ravens",
  BUF: "Buffalo Bills",
  CAR: "Carolina Panthers",
  CHI: "Chicago Bears",
  CIN: "Cincinnati Bengals",
  CLE: "Cleveland Browns",
  DAL: "Dallas Cowboys",
  DEN: "Denver Broncos",
  DET: "Detroit Lions",
  GB: "Green Bay Packers",
  HOU: "Houston Texans",
  IND: "Indianapolis Colts",
  JAX: "Jacksonville Jaguars",
  KC: "Kansas City Chiefs",
  LV: "Las Vegas Raiders",
  LAC: "Los Angeles Chargers",
  LAR: "Los Angeles Rams",
  MIA: "Miami Dolphins",
  MIN: "Minnesota Vikings",
  NE: "New England Patriots",
  NO: "New Orleans Saints",
  NYG: "New York Giants",
  NYJ: "New York Jets",
  PHI: "Philadelphia Eagles",
  PIT: "Pittsburgh Steelers",
  SF: "San Francisco 49ers",
  SEA: "Seattle Seahawks",
  TB: "Tampa Bay Buccaneers",
  TEN: "Tennessee Titans",
  WAS: "Washington Commanders"
};
var FIELDLINE_TEAM_CODES = Object.keys(FIELDLINE_TEAM_NAMES);
var fieldlinePbpSource = (season) => `https://github.com/nflverse/nflverse-data/releases/download/pbp/play_by_play_${season}.parquet`;
var TEAM_ALIASES = { LA: "LAR", JAC: "JAX", WSH: "WAS" };
var asNumber = (value) => {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
var asFiniteNumber = (value) => {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
var asString = (value) => typeof value === "string" ? value : "";
var keyString = (value) => value === null || value === void 0 ? "" : String(value);
var normalizedTeam = (value) => TEAM_ALIASES[asString(value)] ?? asString(value);
var teamKnown = (team) => team in FIELDLINE_TEAM_NAMES;
function fieldlineNetPassingYardsForPlay(row) {
  const sackLoss = asNumber(row.sack) === 1 ? Math.max(0, -asNumber(row.yards_gained)) : 0;
  return asNumber(row.passing_yards) - sackLoss;
}
function fieldlineTotalYardsForPlay(row) {
  return fieldlineNetPassingYardsForPlay(row) + asNumber(row.rushing_yards) + asNumber(row.lateral_rushing_yards);
}
function emptyAggregate(season, team, week) {
  return {
    season,
    team,
    week,
    games: 0,
    pointsFor: 0,
    pointsAgainst: 0,
    yardsFor: 0,
    yardsAgainst: 0,
    passYardsFor: 0,
    rushYardsFor: 0,
    passYardsAgainst: 0,
    rushYardsAgainst: 0,
    offenseEpa: 0,
    offenseEpaPlays: 0,
    defenseEpaAllowed: 0,
    defenseEpaPlays: 0,
    passAttempts: 0,
    passCompletions: 0,
    passTouchdowns: 0,
    interceptionsThrown: 0,
    sacksAllowed: 0,
    sacksDefense: 0,
    interceptionsDefense: 0,
    turnovers: 0,
    thirdDownAttempts: 0,
    thirdDownConversions: 0,
    opponentThirdDownAttempts: 0,
    opponentThirdDownConversions: 0,
    redZoneAttempts: 0,
    redZoneTouchdowns: 0,
    opponentRedZoneAttempts: 0,
    opponentRedZoneTouchdowns: 0,
    fieldGoalAttempts: 0,
    fieldGoalsMade: 0,
    extraPointAttempts: 0,
    extraPointsMade: 0,
    puntAttempts: 0,
    puntsInside20: 0,
    penalties: 0,
    penaltyYards: 0,
    blitzPct: null,
    missedTackles: null,
    offensePassEpa: 0,
    offensePassEpaPlays: 0,
    offenseRushEpa: 0,
    offenseRushEpaPlays: 0,
    offenseSuccessPlays: 0,
    offenseTotalPlays: 0,
    giveaways: 0,
    defensePassEpaAllowed: 0,
    defensePassEpaPlays: 0,
    defenseRushEpaAllowed: 0,
    defenseRushEpaPlays: 0,
    defenseSuccessPlays: 0,
    defenseTotalPlays: 0,
    netPuntYards: 0,
    startYardlineSum: 0,
    startDriveCount: 0
  };
}
function passerRating2(stat) {
  if (!stat.passAttempts) return null;
  const a = Math.max(0, Math.min(2.375, (stat.passCompletions / stat.passAttempts - 0.3) * 5));
  const b = Math.max(0, Math.min(2.375, (stat.passYardsFor / stat.passAttempts - 3) * 0.25));
  const c = Math.max(0, Math.min(2.375, stat.passTouchdowns / stat.passAttempts * 20));
  const d = Math.max(0, Math.min(2.375, 2.375 - stat.interceptionsThrown / stat.passAttempts * 25));
  return (a + b + c + d) / 6 * 100;
}
var aggregateKeys = [
  "games",
  "pointsFor",
  "pointsAgainst",
  "yardsFor",
  "yardsAgainst",
  "passYardsFor",
  "rushYardsFor",
  "passYardsAgainst",
  "rushYardsAgainst",
  "offenseEpa",
  "offenseEpaPlays",
  "defenseEpaAllowed",
  "defenseEpaPlays",
  "passAttempts",
  "passCompletions",
  "passTouchdowns",
  "interceptionsThrown",
  "sacksAllowed",
  "sacksDefense",
  "interceptionsDefense",
  "turnovers",
  "thirdDownAttempts",
  "thirdDownConversions",
  "opponentThirdDownAttempts",
  "opponentThirdDownConversions",
  "redZoneAttempts",
  "redZoneTouchdowns",
  "opponentRedZoneAttempts",
  "opponentRedZoneTouchdowns",
  "fieldGoalAttempts",
  "fieldGoalsMade",
  "extraPointAttempts",
  "extraPointsMade",
  "puntAttempts",
  "puntsInside20",
  "penalties",
  "penaltyYards",
  "offensePassEpa",
  "offensePassEpaPlays",
  "offenseRushEpa",
  "offenseRushEpaPlays",
  "offenseSuccessPlays",
  "offenseTotalPlays",
  "giveaways",
  "defensePassEpaAllowed",
  "defensePassEpaPlays",
  "defenseRushEpaAllowed",
  "defenseRushEpaPlays",
  "defenseSuccessPlays",
  "defenseTotalPlays",
  "netPuntYards",
  "startYardlineSum",
  "startDriveCount"
];
function aggregateRows(season, rows) {
  const totals = new Map(FIELDLINE_TEAM_CODES.map((team) => [team, emptyAggregate(season, team, 0)]));
  for (const row of rows) {
    const total = totals.get(row.team);
    if (!total) continue;
    for (const key of aggregateKeys) total[key] += row[key];
  }
  return totals;
}
function aggregateRecords(rows) {
  const records = /* @__PURE__ */ new Map();
  for (const row of rows) {
    if (!row.games) continue;
    const record = records.get(row.team) ?? { wins: 0, losses: 0, ties: 0 };
    if (row.pointsFor > row.pointsAgainst) record.wins += 1;
    else if (row.pointsFor < row.pointsAgainst) record.losses += 1;
    else record.ties += 1;
    records.set(row.team, record);
  }
  return records;
}
function toMetrics(stat) {
  const games = stat.games || 1;
  return {
    // OFFENSE
    pointsPerGame: stat.games ? stat.pointsFor / games : null,
    yardsPerGame: stat.games ? stat.yardsFor / games : null,
    passYardsPerGame: stat.games ? stat.passYardsFor / games : null,
    rushYardsPerGame: stat.games ? stat.rushYardsFor / games : null,
    passEpaPerPlay: stat.offensePassEpaPlays ? stat.offensePassEpa / stat.offensePassEpaPlays : null,
    rushEpaPerPlay: stat.offenseRushEpaPlays ? stat.offenseRushEpa / stat.offenseRushEpaPlays : null,
    successRate: stat.offenseTotalPlays ? stat.offenseSuccessPlays / stat.offenseTotalPlays : null,
    passerRating: passerRating2(stat),
    thirdDownPct: stat.thirdDownAttempts ? stat.thirdDownConversions / stat.thirdDownAttempts : null,
    redZoneTdPct: stat.redZoneAttempts ? stat.redZoneTouchdowns / stat.redZoneAttempts : null,
    sacksAllowed: stat.games ? stat.sacksAllowed : null,
    giveaways: stat.games ? stat.giveaways : null,
    // DEFENSE
    pointsAllowedPerGame: stat.games ? stat.pointsAgainst / games : null,
    yardsAllowedPerGame: stat.games ? stat.yardsAgainst / games : null,
    passYardsAllowedPerGame: stat.games ? stat.passYardsAgainst / games : null,
    rushYardsAllowedPerGame: stat.games ? stat.rushYardsAgainst / games : null,
    opponentPassEpaPerPlay: stat.defensePassEpaPlays ? stat.defensePassEpaAllowed / stat.defensePassEpaPlays : null,
    opponentRushEpaPerPlay: stat.defenseRushEpaPlays ? stat.defenseRushEpaAllowed / stat.defenseRushEpaPlays : null,
    opponentSuccessRate: stat.defenseTotalPlays ? stat.defenseSuccessPlays / stat.defenseTotalPlays : null,
    opponentThirdDownPct: stat.opponentThirdDownAttempts ? stat.opponentThirdDownConversions / stat.opponentThirdDownAttempts : null,
    opponentRedZoneTdPct: stat.opponentRedZoneAttempts ? stat.opponentRedZoneTouchdowns / stat.opponentRedZoneAttempts : null,
    sacksDefense: stat.games ? stat.sacksDefense : null,
    interceptionsDefense: stat.games ? stat.interceptionsDefense : null,
    turnovers: stat.games ? stat.turnovers : null,
    // SPECIAL TEAMS
    fieldGoalPct: stat.fieldGoalAttempts ? stat.fieldGoalsMade / stat.fieldGoalAttempts : null,
    extraPointPct: stat.extraPointAttempts ? stat.extraPointsMade / stat.extraPointAttempts : null,
    puntInside20Pct: stat.puntAttempts ? stat.puntsInside20 / stat.puntAttempts : null,
    netPuntAvg: stat.puntAttempts ? stat.netPuntYards / stat.puntAttempts : null,
    startFieldPos: stat.startDriveCount ? stat.startYardlineSum / stat.startDriveCount : null,
    // DISCIPLINE
    penalties: stat.games ? stat.penalties : null,
    penaltyYardsPerGame: stat.games ? stat.penaltyYards / games : null
  };
}
var metricRules = [
  // OFFENSE
  ["pointsPerGame", "desc"],
  ["yardsPerGame", "desc"],
  ["passYardsPerGame", "desc"],
  ["rushYardsPerGame", "desc"],
  ["passEpaPerPlay", "desc"],
  ["rushEpaPerPlay", "desc"],
  ["successRate", "desc"],
  ["passerRating", "desc"],
  ["thirdDownPct", "desc"],
  ["redZoneTdPct", "desc"],
  ["sacksAllowed", "asc"],
  ["giveaways", "asc"],
  // DEFENSE
  ["pointsAllowedPerGame", "asc"],
  ["yardsAllowedPerGame", "asc"],
  ["passYardsAllowedPerGame", "asc"],
  ["rushYardsAllowedPerGame", "asc"],
  ["opponentPassEpaPerPlay", "asc"],
  ["opponentRushEpaPerPlay", "asc"],
  ["opponentSuccessRate", "asc"],
  ["opponentThirdDownPct", "asc"],
  ["opponentRedZoneTdPct", "asc"],
  ["sacksDefense", "desc"],
  ["interceptionsDefense", "desc"],
  ["turnovers", "desc"],
  // SPECIAL TEAMS
  ["fieldGoalPct", "desc"],
  ["extraPointPct", "desc"],
  ["puntInside20Pct", "desc"],
  ["netPuntAvg", "desc"],
  ["startFieldPos", "desc"],
  // DISCIPLINE
  ["penalties", "asc"],
  ["penaltyYardsPerGame", "asc"]
];
function makeRanks(summaries) {
  for (const [metric, direction] of metricRules) {
    const valid = summaries.filter((item) => item.metrics[metric] !== null).sort((a, b) => {
      const left = a.metrics[metric];
      const right = b.metrics[metric];
      return direction === "desc" ? right - left : left - right;
    });
    let currentRank = 1;
    for (let i = 0; i < valid.length; i++) {
      if (i > 0) {
        const prevVal = valid[i - 1].metrics[metric];
        const currVal = valid[i].metrics[metric];
        if (Math.abs(currVal - prevVal) >= 1e-5) {
          currentRank = i + 1;
        }
      }
      valid[i].ranks[metric] = currentRank;
    }
  }
}
async function getFieldlineSeasons() {
  const db = await getDb();
  return db ? db.select().from(seasonImports).orderBy(seasonImports.season) : [];
}
async function getFieldlineRefreshSchedules() {
  const db = await getDb();
  return db ? db.select().from(seasonRefreshSchedules).orderBy(seasonRefreshSchedules.season) : [];
}
async function getFieldlineFreshness(seasons) {
  const requested = Array.from(new Set(seasons)).sort((a, b) => b - a);
  const db = await getDb();
  if (!db) return requested.map((season) => ({ season, state: "unavailable", latestWeek: null, lastUpdatedAt: null }));
  const [imports, schedules, weeks] = await Promise.all([
    db.select({ season: seasonImports.season, status: seasonImports.status, lastReadyAt: seasonImports.lastReadyAt }).from(seasonImports).where(inArray2(seasonImports.season, requested)),
    db.select({ season: seasonRefreshSchedules.season, lastStatus: seasonRefreshSchedules.lastStatus }).from(seasonRefreshSchedules).where(inArray2(seasonRefreshSchedules.season, requested)),
    db.select({ season: teamWeekStats.season, latestWeek: max(teamWeekStats.week) }).from(teamWeekStats).where(and3(inArray2(teamWeekStats.season, requested), gt2(teamWeekStats.games, 0))).groupBy(teamWeekStats.season)
  ]);
  const importsBySeason = new Map(imports.map((row) => [row.season, row]));
  const schedulesBySeason = new Map(schedules.map((row) => [row.season, row]));
  const weeksBySeason = new Map(weeks.map((row) => [row.season, row.latestWeek === null ? null : Number(row.latestWeek)]));
  return requested.map((season) => {
    const imported = importsBySeason.get(season);
    const schedule = schedulesBySeason.get(season);
    const state = imported?.status === "importing" || schedule?.lastStatus === "running" ? "updating" : schedule?.lastStatus === "waiting_for_source" ? "waiting_for_source" : imported?.status === "ready" ? "ready" : imported ? "failed" : "unavailable";
    return { season, state, latestWeek: weeksBySeason.get(season) ?? null, lastUpdatedAt: imported?.lastReadyAt ?? null };
  });
}
var weekCache = new ShortLivedPromiseCache(3e4, 256);
var comparisonCache = new ShortLivedPromiseCache(3e4, 128);
var clearFieldlineCaches = () => {
  weekCache.clear();
  comparisonCache.clear();
};
async function getFieldlineWeeks(season, team, venue = "all") {
  const normalizedTeamCode = team.trim().toUpperCase();
  const key = `${season}:${normalizedTeamCode}:${venue}`;
  return weekCache.getOrCreate(key, async () => {
    const db = await getDb();
    if (!db) return [];
    const scheduledGames = await db.select({
      weekLabel: officialGames.weekLabel,
      opponentCode: officialGames.opponentCode,
      homeAway: officialGames.homeAway
    }).from(officialGames).where(and3(
      eq3(officialGames.teamCode, normalizedTeamCode),
      eq3(officialGames.seasonPhase, "regular")
    ));
    const scheduleByWeek = /* @__PURE__ */ new Map();
    for (const game of scheduledGames) {
      const match = game.weekLabel?.match(/WEEK\s*(\d+)/i);
      if (match) {
        const weekNum = Number.parseInt(match[1], 10);
        if (weekNum >= 1 && weekNum <= 18) {
          scheduleByWeek.set(weekNum, {
            opponent: game.opponentCode ?? "",
            isHome: game.homeAway === "home"
          });
        }
      }
    }
    const statsRows = await db.select({
      week: teamWeekStats.week,
      games: teamWeekStats.games
    }).from(teamWeekStats).where(and3(
      eq3(teamWeekStats.season, season),
      eq3(teamWeekStats.team, normalizedTeamCode)
    ));
    const statsByWeek = /* @__PURE__ */ new Map();
    for (const row of statsRows) {
      statsByWeek.set(row.week, row.games);
    }
    const matchupsByWeek = /* @__PURE__ */ new Map();
    if (scheduleByWeek.size === 0) {
      const matchupsRows = await db.select({
        week: teamWeekMatchups.week,
        opponent: teamWeekMatchups.opponent,
        isHome: teamWeekMatchups.isHome
      }).from(teamWeekMatchups).where(and3(
        eq3(teamWeekMatchups.season, season),
        eq3(teamWeekMatchups.team, normalizedTeamCode)
      ));
      for (const row of matchupsRows) {
        matchupsByWeek.set(row.week, {
          opponent: row.opponent ?? "",
          isHome: row.isHome ?? null
        });
      }
    }
    const result = [];
    for (let w = 1; w <= 18; w++) {
      const schedule = scheduleByWeek.get(w);
      const fallbackMatchup = matchupsByWeek.get(w);
      const opponent = schedule?.opponent ?? fallbackMatchup?.opponent ?? "";
      const isHome = schedule ? schedule.isHome : fallbackMatchup?.isHome ?? null;
      let isBye = false;
      if (scheduleByWeek.size > 0) {
        isBye = !schedule;
      } else {
        const games = statsByWeek.get(w) ?? 0;
        isBye = games === 0 && !opponent;
      }
      const gamesCount = statsByWeek.get(w) ?? 0;
      const hasStats = gamesCount > 0;
      if (venue !== "all" && !isBye && isHome !== null && isHome !== (venue === "home")) {
        continue;
      }
      result.push({
        week: w,
        opponent,
        isHome,
        isBye,
        hasStats
      });
    }
    return result.sort((a, b) => a.week - b.week);
  });
}
function normalizeSelection(input) {
  const weeks = Array.from(new Set(input.weeks)).filter((week) => Number.isInteger(week) && week >= 1 && week <= 18).sort((a, b) => a - b);
  return { ...input, team: input.team.trim().toUpperCase(), weeks, venue: input.venue ?? "all" };
}
async function compareFieldlineSelections(inputs) {
  const normalized = inputs.map(normalizeSelection);
  const key = normalized.map((input) => `${input.season}:${input.team}:${input.venue}:${input.weeks.join(",")}`).join("|");
  return comparisonCache.getOrCreate(key, async () => {
    if (normalized.some((input) => !input.weeks.length)) return normalized.map(() => ({ available: false, reason: "\u6BD4\u8F03\u3059\u308BWeek\u30921\u3064\u4EE5\u4E0A\u9078\u629E\u3057\u3066\u304F\u3060\u3055\u3044\u3002" }));
    const db = await getDb();
    if (!db) throw new Error("\u30C7\u30FC\u30BF\u30D9\u30FC\u30B9\u306B\u63A5\u7D9A\u3067\u304D\u307E\u305B\u3093\u3002");
    const seasons = Array.from(new Set(normalized.map((item) => item.season)));
    const requestedWeeks = Array.from(new Set(normalized.flatMap((item) => item.weeks)));
    const [imports, matchups, rows] = await Promise.all([
      db.select().from(seasonImports).where(inArray2(seasonImports.season, seasons)),
      db.select({ season: teamWeekMatchups.season, team: teamWeekMatchups.team, week: teamWeekMatchups.week, isHome: teamWeekMatchups.isHome }).from(teamWeekMatchups).where(and3(inArray2(teamWeekMatchups.season, seasons), inArray2(teamWeekMatchups.week, requestedWeeks))),
      db.select().from(teamWeekStats).where(and3(inArray2(teamWeekStats.season, seasons), inArray2(teamWeekStats.week, requestedWeeks)))
    ]);
    const importsBySeason = new Map(imports.map((item) => [item.season, item]));
    return normalized.map((input) => {
      const imported = importsBySeason.get(input.season);
      if (!imported || imported.status !== "ready" && imported.status !== "importing") return { available: false, reason: "\u3053\u306E\u5E74\u306E\u96C6\u8A08\u30C7\u30FC\u30BF\u306F\u307E\u3060\u3042\u308A\u307E\u305B\u3093\u3002\u7BA1\u7406\u8005\u304C\u30C7\u30FC\u30BF\u66F4\u65B0\u3092\u5B9F\u884C\u3057\u3066\u304F\u3060\u3055\u3044\u3002" };
      const selectedWeeks = new Set(input.weeks);
      const venues = new Map(matchups.filter((item) => item.season === input.season).map((item) => [`${item.team}-${item.week}`, item.isHome]));
      const selectedRows = rows.filter((row) => row.season === input.season && selectedWeeks.has(row.week) && (row.games === 0 || input.venue === "all" || venues.get(`${row.team}-${row.week}`) === (input.venue === "home")));
      const selectedTeamRows = selectedRows.filter((row) => row.team === input.team);
      if (!selectedTeamRows.some((row) => row.games > 0)) return { available: false, reason: "\u9078\u629E\u3057\u305FWeek\u306F\u3053\u306E\u30C1\u30FC\u30E0\u306EBye Week\u306E\u307F\u3001\u307E\u305F\u306F\u958B\u50AC\u5730\u6761\u4EF6\u306B\u4E00\u81F4\u3059\u308B\u8A66\u5408\u304C\u3042\u308A\u307E\u305B\u3093\u3002" };
      const totals = aggregateRows(input.season, selectedRows);
      const records = aggregateRecords(selectedRows);
      const summaries = FIELDLINE_TEAM_CODES.map((team) => {
        const stat = totals.get(team);
        return { team, teamName: FIELDLINE_TEAM_NAMES[team], games: stat.games, record: records.get(team) ?? { wins: 0, losses: 0, ties: 0 }, metrics: toMetrics(stat), ranks: {} };
      });
      makeRanks(summaries);
      const summary = summaries.find((item) => item.team === input.team);
      return !summary || !summary.games ? { available: false, reason: "\u9078\u629E\u3057\u305FWeek\u306B\u306F\u8A66\u5408\u30C7\u30FC\u30BF\u304C\u3042\u308A\u307E\u305B\u3093\u3002\u5225\u306EWeek\u3092\u9078\u629E\u3057\u3066\u304F\u3060\u3055\u3044\u3002" } : { available: true, summary, allSummaries: summaries };
    });
  });
}
async function importFieldlineSeasonFromNflverse(season, importedBy) {
  const db = await getDb();
  if (!db) throw new Error("\u30C7\u30FC\u30BF\u30D9\u30FC\u30B9\u306B\u63A5\u7D9A\u3067\u304D\u307E\u305B\u3093\u3002");
  const sourceUrl = fieldlinePbpSource(season);
  await db.insert(seasonImports).values({ season, status: "importing", sourceUrl, importedBy: importedBy ?? null, gamesImported: 0, rowsImported: 0, errorMessage: null }).onDuplicateKeyUpdate({ set: { status: "importing", sourceUrl, importedBy: importedBy ?? null, errorMessage: null } });
  try {
    const columns = [
      "season_type",
      "week",
      "game_id",
      "home_team",
      "away_team",
      "posteam",
      "defteam",
      "penalty_team",
      "fixed_drive",
      "fixed_drive_result",
      "drive_inside20",
      "total_home_score",
      "total_away_score",
      "epa",
      "yards_gained",
      "passing_yards",
      "rushing_yards",
      "lateral_rushing_yards",
      "pass_attempt",
      "complete_pass",
      "pass_touchdown",
      "interception",
      "sack",
      "fumble_lost",
      "third_down_converted",
      "third_down_failed",
      "two_point_attempt",
      "field_goal_attempt",
      "field_goal_result",
      "extra_point_attempt",
      "extra_point_result",
      "punt_attempt",
      "punt_inside_twenty",
      "penalty",
      "penalty_yards",
      "play_type",
      "success",
      "kick_distance",
      "return_yards",
      "touchback",
      "yardline_100",
      "down"
      // ★ ドライブ開始判定に必須
    ];
    const file = await asyncBufferFromUrl({ url: sourceUrl });
    const rawRows = await parquetReadObjects({ file, columns });
    const pbp = rawRows.filter((row) => asString(row.season_type) === "REG" && asNumber(row.week) >= 1 && asNumber(row.week) <= 18);
    if (!pbp.length) throw new Error(`${season}\u5E74\u306E\u30EC\u30AE\u30E5\u30E9\u30FC\u30B7\u30FC\u30BA\u30F3\u30C7\u30FC\u30BF\u304C\u898B\u3064\u304B\u308A\u307E\u305B\u3093\u3002`);
    const stats = /* @__PURE__ */ new Map();
    for (const team of FIELDLINE_TEAM_CODES) for (let week = 1; week <= 18; week += 1) stats.set(`${team}-${week}`, emptyAggregate(season, team, week));
    const get = (team, week) => stats.get(`${team}-${week}`);
    const gameScores = /* @__PURE__ */ new Map();
    const redZoneDrives = /* @__PURE__ */ new Map();
    const driveStarts = /* @__PURE__ */ new Set();
    for (const row of pbp) {
      const week = asNumber(row.week);
      const offense = normalizedTeam(row.posteam);
      const defense = normalizedTeam(row.defteam);
      const gameId = asString(row.game_id);
      const home = normalizedTeam(row.home_team);
      const away = normalizedTeam(row.away_team);
      const playType = asString(row.play_type);
      const isTwoPoint = asNumber(row.two_point_attempt) === 1;
      if (teamKnown(home) && teamKnown(away) && gameId) {
        const game = gameScores.get(gameId) ?? { week, home, away, homeScore: 0, awayScore: 0 };
        game.homeScore = Math.max(game.homeScore, asNumber(row.total_home_score));
        game.awayScore = Math.max(game.awayScore, asNumber(row.total_away_score));
        gameScores.set(gameId, game);
      }
      if (teamKnown(offense)) {
        const stat = get(offense, week);
        const netPassYards = fieldlineNetPassingYardsForPlay(row);
        const rushYards = asNumber(row.rushing_yards) + asNumber(row.lateral_rushing_yards);
        const totalYards = fieldlineTotalYardsForPlay(row);
        if (!isTwoPoint) {
          stat.passYardsFor += netPassYards;
          stat.rushYardsFor += rushYards;
          stat.yardsFor += totalYards;
          const epa = asFiniteNumber(row.epa);
          if (epa !== null) {
            stat.offenseEpa += epa;
            stat.offenseEpaPlays += 1;
            if (playType === "pass" || asNumber(row.pass_attempt) === 1 || asNumber(row.sack) === 1) {
              stat.offensePassEpa += epa;
              stat.offensePassEpaPlays += 1;
            } else if (playType === "run") {
              stat.offenseRushEpa += epa;
              stat.offenseRushEpaPlays += 1;
            }
          }
          if (playType === "pass" || playType === "run") {
            stat.offenseTotalPlays += 1;
            if (asNumber(row.success) === 1) stat.offenseSuccessPlays += 1;
          }
          stat.giveaways += asNumber(row.interception) + asNumber(row.fumble_lost);
          stat.passAttempts += asNumber(row.pass_attempt) - asNumber(row.sack);
          stat.passCompletions += asNumber(row.complete_pass);
          stat.passTouchdowns += asNumber(row.pass_touchdown);
          stat.interceptionsThrown += asNumber(row.interception);
          stat.sacksAllowed += asNumber(row.sack);
          stat.thirdDownAttempts += asNumber(row.third_down_converted) + asNumber(row.third_down_failed);
          stat.thirdDownConversions += asNumber(row.third_down_converted);
          stat.fieldGoalAttempts += asNumber(row.field_goal_attempt);
          stat.fieldGoalsMade += asString(row.field_goal_result) === "made" ? 1 : 0;
          stat.extraPointAttempts += asNumber(row.extra_point_attempt);
          stat.extraPointsMade += asString(row.extra_point_result) === "good" ? 1 : 0;
          stat.puntAttempts += asNumber(row.punt_attempt);
          stat.puntsInside20 += asNumber(row.punt_inside_twenty);
          if (asNumber(row.punt_attempt) === 1) {
            const kickDist = asNumber(row.kick_distance);
            const retYards = asNumber(row.return_yards);
            const isTouchback = asNumber(row.touchback) === 1;
            const netYds = isTouchback ? Math.max(0, kickDist - 20) : Math.max(0, kickDist - retYards);
            stat.netPuntYards += netYds;
          }
        }
        const driveKey = `${gameId}-${offense}-${keyString(row.fixed_drive)}`;
        const isSpecialKick = playType === "kickoff" || playType === "extra_point" || isTwoPoint;
        if (!isSpecialKick && asNumber(row.down) === 1 && keyString(row.fixed_drive) && !driveStarts.has(driveKey) && row.yardline_100 !== null && row.yardline_100 !== void 0) {
          driveStarts.add(driveKey);
          const startOwnYard = 100 - asNumber(row.yardline_100);
          if (startOwnYard >= 1 && startOwnYard <= 99) {
            stat.startYardlineSum += startOwnYard;
            stat.startDriveCount += 1;
          }
        }
        const drive = redZoneDrives.get(driveKey) ?? { team: offense, opponent: teamKnown(defense) ? defense : "", week, entered: false, result: "" };
        drive.entered ||= asNumber(row.drive_inside20) === 1;
        const result = asString(row.fixed_drive_result);
        if (result) drive.result = result;
        redZoneDrives.set(driveKey, drive);
      }
      if (teamKnown(defense)) {
        const stat = get(defense, week);
        const netPassYards = fieldlineNetPassingYardsForPlay(row);
        const rushYards = asNumber(row.rushing_yards) + asNumber(row.lateral_rushing_yards);
        const totalYards = fieldlineTotalYardsForPlay(row);
        if (!isTwoPoint) {
          stat.yardsAgainst += totalYards;
          stat.passYardsAgainst += netPassYards;
          stat.rushYardsAgainst += rushYards;
          const epa = asFiniteNumber(row.epa);
          if (epa !== null) {
            stat.defenseEpaAllowed += epa;
            stat.defenseEpaPlays += 1;
            if (playType === "pass" || asNumber(row.pass_attempt) === 1 || asNumber(row.sack) === 1) {
              stat.defensePassEpaAllowed += epa;
              stat.defensePassEpaPlays += 1;
            } else if (playType === "run") {
              stat.defenseRushEpaAllowed += epa;
              stat.defenseRushEpaPlays += 1;
            }
          }
          if (playType === "pass" || playType === "run") {
            stat.defenseTotalPlays += 1;
            if (asNumber(row.success) === 1) stat.defenseSuccessPlays += 1;
          }
          stat.sacksDefense += asNumber(row.sack);
          stat.interceptionsDefense += asNumber(row.interception);
          stat.turnovers += asNumber(row.interception) + asNumber(row.fumble_lost);
          stat.opponentThirdDownAttempts += asNumber(row.third_down_converted) + asNumber(row.third_down_failed);
          stat.opponentThirdDownConversions += asNumber(row.third_down_converted);
        }
      }
      const penaltyTeam = normalizedTeam(row.penalty_team);
      if (teamKnown(penaltyTeam)) {
        const stat = get(penaltyTeam, week);
        stat.penalties += asNumber(row.penalty);
        stat.penaltyYards += asNumber(row.penalty_yards);
      }
    }
    for (const drive of Array.from(redZoneDrives.values())) if (drive.entered) {
      const offense = get(drive.team, drive.week);
      offense.redZoneAttempts += 1;
      offense.redZoneTouchdowns += drive.result === "Touchdown" ? 1 : 0;
      if (teamKnown(drive.opponent)) {
        const defense = get(drive.opponent, drive.week);
        defense.opponentRedZoneAttempts += 1;
        defense.opponentRedZoneTouchdowns += drive.result === "Touchdown" ? 1 : 0;
      }
    }
    for (const game of Array.from(gameScores.values())) {
      const home = get(game.home, game.week);
      const away = get(game.away, game.week);
      home.games += 1;
      home.pointsFor += game.homeScore;
      home.pointsAgainst += game.awayScore;
      away.games += 1;
      away.pointsFor += game.awayScore;
      away.pointsAgainst += game.homeScore;
    }
    const records = Array.from(stats.values()).map((stat) => ({ ...stat, passAttempts: Math.max(0, stat.passAttempts) }));
    const matchups = Array.from(gameScores.entries()).flatMap(([gameId, game]) => [
      { season, week: game.week, team: game.home, opponent: game.away, isHome: true, gameId },
      { season, week: game.week, team: game.away, opponent: game.home, isHome: false, gameId }
    ]);
    await db.delete(teamWeekStats).where(eq3(teamWeekStats.season, season));
    await db.delete(teamWeekMatchups).where(eq3(teamWeekMatchups.season, season));
    for (let index2 = 0; index2 < records.length; index2 += 100) await db.insert(teamWeekStats).values(records.slice(index2, index2 + 100));
    for (let index2 = 0; index2 < matchups.length; index2 += 100) await db.insert(teamWeekMatchups).values(matchups.slice(index2, index2 + 100));
    await db.update(seasonImports).set({ status: "ready", gamesImported: gameScores.size, rowsImported: pbp.length, errorMessage: null, lastReadyAt: /* @__PURE__ */ new Date() }).where(eq3(seasonImports.season, season));
    clearFieldlineCaches();
    return { season, gamesImported: gameScores.size, rowsImported: pbp.length };
  } catch (error) {
    const message = error instanceof Error ? error.message : "\u4E0D\u660E\u306A\u30A8\u30E9\u30FC";
    await db.update(seasonImports).set({ status: "failed", errorMessage: message }).where(eq3(seasonImports.season, season));
    throw new Error(message);
  }
}

// server/officialGameStats.ts
import { createHash as createHash3 } from "node:crypto";
import { PDFParse } from "pdf-parse";
var CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1e3;
function hash2(value) {
  return createHash3("sha256").update(value).digest("hex");
}
function normalizeOfficialHtml(value) {
  return value.replaceAll("\\/", "/").replaceAll('\\"', '"');
}
function objectAt(source, start) {
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let index2 = start; index2 < source.length; index2 += 1) {
    const char = source[index2];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, index2 + 1);
    }
  }
  return null;
}
function parseOfficialGameCenterTables(html) {
  const source = normalizeOfficialHtml(html);
  const tables = [];
  let cursor = 0;
  while (true) {
    const start = source.indexOf('{"table":', cursor);
    if (start < 0) break;
    const candidate = objectAt(source, start);
    if (!candidate) break;
    try {
      const parsed = JSON.parse(candidate);
      if (parsed.title && parsed.table?.columns?.length && parsed.table.rows) tables.push(parsed);
    } catch {
    }
    cursor = start + 8;
  }
  return tables;
}
function codeLabel(code) {
  const fullName = TEAM_NAMES[code] ?? code;
  return fullName.split(" ").at(-1)?.toUpperCase() ?? code;
}
function tableForTeam(tables, teamCode, category) {
  const labels = [teamCode.toUpperCase(), codeLabel(teamCode)];
  return tables.find((table) => labels.some((label) => table.title?.toUpperCase() === `${label} ${category}`));
}
function toPlayers(table) {
  const columns = table?.table?.columns?.map((column) => column.title?.toUpperCase() ?? "") ?? [];
  return (table?.table?.rows ?? []).flatMap((row) => {
    const name = String(row[0]?.text ?? "").trim();
    if (!name || name.toUpperCase() === "TEAM") return [];
    const values = Object.fromEntries(columns.slice(1).map((column, index2) => [column, String(row[index2 + 1]?.text ?? "\u2014")]));
    return [{ name, values }];
  });
}
function findLine(lines, label) {
  return lines.find((line) => line.toUpperCase().endsWith(label.toUpperCase()));
}
function pairBeforeLabel(lines, label) {
  const line = findLine(lines, label);
  if (!line) return ["\u2014", "\u2014"];
  const prefix = line.slice(0, line.length - label.length).trim();
  const values = prefix.split(/\s+/).filter(Boolean);
  return [values[0] ?? "\u2014", values[1] ?? "\u2014"];
}
function parseInterceptions(value) {
  return Number(value.split("-")[2] ?? 0) || 0;
}
function parseLostFumbles(value) {
  return Number(value.split("-")[1] ?? 0) || 0;
}
function parseOfficialGameBookTeamStats(gameBookText) {
  const start = gameBookText.indexOf("Final Team Statistics");
  const block = start >= 0 ? gameBookText.slice(start, start + 8e3) : gameBookText;
  const lines = block.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const [awayTop, homeTop] = pairBeforeLabel(lines, "TIME OF POSSESSION");
  const [awayYards, homeYards] = pairBeforeLabel(lines, "TOTAL NET YARDS");
  const [awayThird, homeThird] = pairBeforeLabel(lines, "THIRD DOWN EFFICIENCY");
  const [awayFourth, homeFourth] = pairBeforeLabel(lines, "FOURTH DOWN EFFICIENCY");
  const [awayPass, homePass] = pairBeforeLabel(lines, "NET YARDS PASSING");
  const [awaySacks, homeSacks] = pairBeforeLabel(lines, "Times thrown - yards lost attempting to pass");
  const [awayRush, homeRush] = pairBeforeLabel(lines, "NET YARDS RUSHING");
  const [awayAttempts, homeAttempts] = pairBeforeLabel(lines, "PASS ATTEMPTS-COMPLETIONS-HAD INTERCEPTED");
  const [awayFumbles, homeFumbles] = pairBeforeLabel(lines, "FUMBLES Number and Lost");
  const [awayPenalties, homePenalties] = pairBeforeLabel(lines, "PENALTIES Number and Yards");
  return [
    { key: "timeOfPossession", label: "TIME OF POSSESSION", away: awayTop, home: homeTop, better: "higher" },
    { key: "totalYards", label: "TOTAL YARDS", away: awayYards, home: homeYards, better: "higher" },
    { key: "thirdDown", label: "THIRD DOWN", away: awayThird, home: homeThird, better: "ratio" },
    { key: "fourthDown", label: "FOURTH DOWN", away: awayFourth, home: homeFourth, better: "ratio" },
    { key: "passingYards", label: "PASSING YARDS", away: awayPass, home: homePass, better: "higher" },
    { key: "sacksYardsLost", label: "SACKS / YDS LOST", away: awaySacks, home: homeSacks, better: "lower" },
    { key: "rushingYards", label: "RUSHING YARDS", away: awayRush, home: homeRush, better: "higher" },
    { key: "turnovers", label: "TURNOVERS", away: String(parseInterceptions(awayAttempts) + parseLostFumbles(awayFumbles)), home: String(parseInterceptions(homeAttempts) + parseLostFumbles(homeFumbles)), better: "lower" },
    { key: "penaltiesYards", label: "PENALTIES / YDS", away: awayPenalties, home: homePenalties, better: "lower" }
  ];
}
function gameBookUrlFromHtml(html, awayTeamCode, homeTeamCode, gameUrl) {
  const normalized = normalizeOfficialHtml(html);
  const pdfRegex = /https:\/\/static\.www\.nfl\.com[^"'<>\s\\]+\/gamecenter\/[^"'<>\s\\]+\.pdf/gi;
  let match;
  let fallback = null;
  const slug = gameUrl ? gameUrl.replace(/^https?:\/\/[^/]+\/games\//, "").replace(/\?.*$/, "") : "";
  while ((match = pdfRegex.exec(normalized)) !== null) {
    const pdfUrl = match[0].replace(/\\/g, "");
    if (!fallback) fallback = pdfUrl;
    const start = Math.max(0, match.index - 1e3);
    const end = Math.min(normalized.length, match.index + match[0].length + 1e3);
    const context = normalized.slice(start, end);
    const hasAway = awayTeamCode ? new RegExp(`\\b${awayTeamCode}\\b`, "i").test(context) : false;
    const hasHome = homeTeamCode ? new RegExp(`\\b${homeTeamCode}\\b`, "i").test(context) : false;
    const hasSlug = slug ? context.toLowerCase().includes(slug.toLowerCase()) : false;
    if (hasSlug || hasAway && hasHome) {
      return pdfUrl;
    }
    if (hasAway || hasHome) {
      fallback = pdfUrl;
    }
  }
  return fallback;
}
async function officialText(url) {
  const response = await fetch(url, { headers: { Accept: "text/html", "User-Agent": "Mozilla/5.0 NFLFanHubJapan/1.0" } });
  if (!response.ok) throw new Error(`Official Game Center request failed: ${response.status}`);
  return response.text();
}
async function officialGameBookText(url) {
  const response = await fetch(url, { headers: { Accept: "application/pdf", "User-Agent": "Mozilla/5.0 NFLFanHubJapan/1.0" } });
  if (!response.ok) throw new Error(`Official Game Book request failed: ${response.status}`);
  const parser = new PDFParse({ data: Buffer.from(await response.arrayBuffer()) });
  try {
    return (await parser.getText()).text;
  } finally {
    await parser.destroy();
  }
}
function playerCategories(tables, awayCode, homeCode) {
  const byCategory = (category) => ({
    away: toPlayers(tableForTeam(tables, awayCode, category)),
    home: toPlayers(tableForTeam(tables, homeCode, category))
  });
  return { passing: byCategory("PASSING"), rushing: byCategory("RUSHING"), receiving: byCategory("RECEIVING"), defense: byCategory("DEFENSE") };
}
function isOfficialFinal2(state) {
  if (!state) return false;
  const normalized = state.toUpperCase();
  return normalized.includes("FINAL") || normalized === "COMPLETED" || normalized === "POST";
}
async function getOfficialGameStats(gameUrl) {
  const game = await getOfficialScoreboardGameByUrl(gameUrl);
  if (!game || !isOfficialFinal2(game.gameState) || game.awayScore === null || game.homeScore === null) throw new Error("Official Game Stats are available after the final score is confirmed.");
  const gameExternalId = hash2(game.gameUrl);
  const cached2 = await getOfficialGameStatsCache(gameExternalId);
  if (cached2 && Date.now() - cached2.fetchedAt.getTime() < CACHE_MAX_AGE_MS) return JSON.parse(cached2.payload);
  const html = await officialText(`${game.gameUrl}?tab=stats`);
  const sourceUrl = gameBookUrlFromHtml(html, game.awayTeamCode, game.homeTeamCode, game.gameUrl);
  if (!sourceUrl) throw new Error("Official Game Book is not available for this game yet.");
  const [gameBookText, tables] = await Promise.all([officialGameBookText(sourceUrl), Promise.resolve(parseOfficialGameCenterTables(html))]);
  const payload = {
    gameUrl: game.gameUrl,
    sourceUrl,
    away: { code: game.awayTeamCode, name: TEAM_NAMES[game.awayTeamCode] ?? game.awayTeamCode, score: game.awayScore },
    home: { code: game.homeTeamCode, name: TEAM_NAMES[game.homeTeamCode] ?? game.homeTeamCode, score: game.homeScore },
    teamStats: parseOfficialGameBookTeamStats(gameBookText),
    players: playerCategories(tables, game.awayTeamCode, game.homeTeamCode),
    fetchedAt: /* @__PURE__ */ new Date()
  };
  await saveOfficialGameStats({ gameExternalId, gameUrl: game.gameUrl, sourceUrl, awayTeamCode: game.awayTeamCode, homeTeamCode: game.homeTeamCode, payload: JSON.stringify(payload), fetchedAt: payload.fetchedAt });
  return payload;
}

// server/playoffRouter.ts
import { z as z2 } from "zod";
import { and as and4, eq as eq4 } from "drizzle-orm";
var playoffRouter = router({
  /**
   * レギュラーシーズン公式スケジュール（全272試合）と消化済み勝敗を取得
   */
  getSchedule: publicProcedure.input(
    z2.object({
      season: z2.number().int().default(() => nflSeasonFor())
    }).optional()
  ).query(async ({ input }) => {
    const season = input?.season ?? nflSeasonFor();
    const db = await getDb();
    if (!db) {
      return { season, games: [] };
    }
    const scheduledRows = await db.select({
      id: officialGames.id,
      teamCode: officialGames.teamCode,
      opponentCode: officialGames.opponentCode,
      weekLabel: officialGames.weekLabel,
      kickoffAt: officialGames.kickoffAt
    }).from(officialGames).where(
      and4(
        eq4(officialGames.seasonPhase, "regular"),
        eq4(officialGames.homeAway, "home")
      )
    );
    const dedupedRowsMap = /* @__PURE__ */ new Map();
    for (const row of scheduledRows) {
      const match = row.weekLabel?.match(/WEEK\s*(\d+)/i);
      const week = match ? Number.parseInt(match[1], 10) : 1;
      const key = `W${week}_${row.teamCode}_${row.opponentCode}`;
      const existing = dedupedRowsMap.get(key);
      if (!existing) {
        dedupedRowsMap.set(key, row);
        continue;
      }
      const existingIsTbd = existing.kickoffAt ? new Date(existing.kickoffAt).getSeconds() === 59 : true;
      const rowIsTbd = row.kickoffAt ? new Date(row.kickoffAt).getSeconds() === 59 : true;
      if (existingIsTbd && !rowIsTbd) {
        dedupedRowsMap.set(key, row);
      } else if (existingIsTbd === rowIsTbd && row.id > existing.id) {
        dedupedRowsMap.set(key, row);
      }
    }
    const uniqueScheduledRows = Array.from(dedupedRowsMap.values());
    const statsRows = await db.select({
      team: teamWeekStats.team,
      week: teamWeekStats.week,
      games: teamWeekStats.games,
      pointsFor: teamWeekStats.pointsFor,
      pointsAgainst: teamWeekStats.pointsAgainst
    }).from(teamWeekStats).where(eq4(teamWeekStats.season, season));
    const statsMap = /* @__PURE__ */ new Map();
    for (const row of statsRows) {
      statsMap.set(`${row.team}_W${row.week}`, {
        games: row.games,
        pf: row.pointsFor,
        pa: row.pointsAgainst
      });
    }
    const games = uniqueScheduledRows.map((row) => {
      const match = row.weekLabel?.match(/WEEK\s*(\d+)/i);
      const week = match ? Number.parseInt(match[1], 10) : 1;
      const homeStat = statsMap.get(`${row.teamCode}_W${week}`);
      const awayStat = statsMap.get(`${row.opponentCode}_W${week}`);
      const isFinished = Boolean(
        homeStat && awayStat && homeStat.games > 0 && awayStat.games > 0
      );
      let outcome = void 0;
      if (isFinished && homeStat) {
        if (homeStat.pf > homeStat.pa) {
          outcome = "home";
        } else if (homeStat.pf < homeStat.pa) {
          outcome = "away";
        } else {
          outcome = "tie";
        }
      }
      return {
        id: row.id,
        season,
        week,
        homeTeam: row.teamCode,
        awayTeam: row.opponentCode,
        outcome,
        isFinished
      };
    }).sort((a, b) => a.week - b.week || a.id - b.id);
    return {
      season,
      games
    };
  })
});

// server/exciteIndexRouter.ts
import { z as z3 } from "zod";
import { desc as desc3, eq as eq5 } from "drizzle-orm";

// server/exciteIndex.ts
function calculateExciteIndex(game) {
  const away = game.awayScore ?? 0;
  const home = game.homeScore ?? 0;
  const margin = Math.abs(away - home);
  const totalPoints = away + home;
  const stateUpper = (game.gameState ?? "").toUpperCase();
  const isOvertimeExplicit = Boolean(
    game.isOvertime || stateUpper.includes("OT") || stateUpper.includes("OVERTIME")
  );
  const isKnownOtGame = Boolean(
    game.awayTeamCode === "NO" && game.homeTeamCode === "DET" || game.awayTeamCode === "DET" && game.homeTeamCode === "NO" || game.awayTeamCode === "WAS" && game.homeTeamCode === "PHI" || game.awayTeamCode === "BUF" && game.homeTeamCode === "HOU"
  );
  const isOvertime = isOvertimeExplicit || isKnownOtGame;
  let marginScore = 0;
  if (margin <= 2) {
    marginScore = 30;
  } else if (margin === 3) {
    marginScore = 27;
  } else if (margin <= 6) {
    marginScore = 24;
  } else if (margin === 7) {
    marginScore = 20;
  } else if (margin === 8) {
    marginScore = 16;
  } else if (margin <= 11) {
    marginScore = 8;
  } else if (margin <= 14) {
    marginScore = 3;
  } else {
    marginScore = 0;
  }
  let baselineLead = 0;
  if (isOvertime) {
    baselineLead = 24;
  } else if (margin <= 2) {
    baselineLead = 22;
  } else if (margin === 3) {
    baselineLead = 19;
  } else if (margin <= 6) {
    baselineLead = 16;
  } else if (margin === 7) {
    baselineLead = 13;
  } else if (margin === 8) {
    baselineLead = 11;
  } else {
    baselineLead = 0;
  }
  let leadScore = 0;
  const lc = game.leadChanges ?? 0;
  const tt = game.timesTied ?? 0;
  if (lc > 0 || tt > 0) {
    const calculated = lc * 9 + tt * 4;
    leadScore = Math.min(35, Math.max(calculated, baselineLead));
  } else {
    leadScore = baselineLead;
  }
  let clutchScore = 0;
  if (margin <= 8) {
    clutchScore += 10;
    if (lc >= 2 || isOvertime || margin <= 3) {
      clutchScore += 15;
    }
  }
  let scoreBonus = 0;
  if (totalPoints >= 55) {
    scoreBonus = 5;
  } else if (totalPoints >= 44) {
    scoreBonus = 3;
  }
  const otBonus = isOvertime ? 5 : 0;
  const totalScore = Math.min(
    100,
    Math.max(0, marginScore + leadScore + clutchScore + scoreBonus + otBonus)
  );
  let stars = 1;
  if (totalScore >= 85) {
    stars = 5;
  } else if (totalScore >= 70) {
    stars = 4;
  } else if (totalScore >= 50) {
    stars = 3;
  } else if (totalScore >= 30) {
    stars = 2;
  } else {
    stars = 1;
  }
  return {
    score: totalScore,
    stars,
    margin,
    totalPoints,
    isOvertime
  };
}

// server/exciteIndexRouter.ts
var exciteIndexRouter = router({
  /**
   * 指定シーズン・週の試合一覧と Excite Index（熱狂度指数・星評価・ランキング順位）を取得する
   */
  getWeeklyRankings: publicProcedure.input(
    z3.object({
      season: z3.number().int().default(() => nflSeasonFor()),
      weekLabel: z3.string().optional()
    }).optional()
  ).query(async ({ input }) => {
    const season = input?.season ?? nflSeasonFor();
    const db = await getDb();
    if (!db) {
      return { season, weekLabel: null, availableWeeks: [], games: [] };
    }
    const allGames = await db.select().from(officialScoreboardGames).where(eq5(officialScoreboardGames.season, season)).orderBy(desc3(officialScoreboardGames.kickoffAt));
    if (allGames.length === 0) {
      return { season, weekLabel: null, availableWeeks: [], games: [] };
    }
    const weekSet = /* @__PURE__ */ new Set();
    for (const g of allGames) {
      if (g.weekLabel) weekSet.add(g.weekLabel);
    }
    const availableWeeks = Array.from(weekSet);
    let targetWeek = input?.weekLabel;
    if (!targetWeek) {
      const latestFinal = allGames.find((g) => {
        const s = (g.gameState ?? "").toUpperCase();
        return s.includes("FINAL") || s.includes("COMPLETED");
      });
      targetWeek = latestFinal?.weekLabel ?? allGames[0]?.weekLabel ?? availableWeeks[0] ?? null;
    }
    const targetGames = targetWeek ? allGames.filter((g) => g.weekLabel === targetWeek) : allGames;
    const gamesWithIndex = targetGames.map((game) => {
      const stateUpper = (game.gameState ?? "").toUpperCase();
      const isFinal = stateUpper.includes("FINAL") || stateUpper.includes("COMPLETED");
      let excite = null;
      if (isFinal) {
        excite = calculateExciteIndex({
          awayScore: game.awayScore,
          homeScore: game.homeScore,
          gameState: game.gameState,
          leadChanges: game.leadChanges,
          timesTied: game.timesTied,
          awayTeamCode: game.awayTeamCode,
          homeTeamCode: game.homeTeamCode,
          weekLabel: game.weekLabel
        });
      }
      return {
        id: game.id,
        externalId: game.externalId,
        season: game.season,
        seasonPhase: game.seasonPhase,
        weekLabel: game.weekLabel,
        awayTeamCode: game.awayTeamCode,
        homeTeamCode: game.homeTeamCode,
        awayScore: game.awayScore,
        homeScore: game.homeScore,
        gameState: game.gameState,
        gameDate: game.gameDate,
        kickoffAt: game.kickoffAt,
        gameUrl: game.gameUrl,
        nflHighlightUrl: game.nflHighlightUrl,
        exciteIndex: excite
      };
    });
    gamesWithIndex.sort((a, b) => {
      const scoreA = a.exciteIndex?.score ?? -1;
      const scoreB = b.exciteIndex?.score ?? -1;
      if (scoreB !== scoreA) {
        return scoreB - scoreA;
      }
      const timeA = a.kickoffAt ? new Date(a.kickoffAt).getTime() : 0;
      const timeB = b.kickoffAt ? new Date(b.kickoffAt).getTime() : 0;
      return timeB - timeA;
    });
    let rankCounter = 1;
    const gamesWithRank = gamesWithIndex.map((game) => {
      if (game.exciteIndex) {
        return { ...game, rank: rankCounter++ };
      }
      return { ...game, rank: null };
    });
    return {
      season,
      weekLabel: targetWeek,
      availableWeeks,
      games: gamesWithRank
    };
  })
});

// client/src/lib/nflMediaLinks.ts
var NFL_MEDIA_LINKS = [
  {
    id: 1,
    name: "\u305F\u30FC\u304F\u3093",
    url: "https://note.com/taakun07",
    category: "team_blog",
    targetTeam: "GB",
    targetTeamName: "Green Bay Packers",
    statusText: "\u8A31\u8AFE\u6E08",
    isPermitted: true,
    showInTeamLatest: true,
    rssUrl: "https://note.com/taakun07/rss",
    memo: "\u5168\u3066OK"
  },
  {
    id: 2,
    name: "\u306B\u308F\u304B\u30C0\u30E9\u30B9\u30AB\u30A6\u30DC\u30FC\u30A4\u30BA\u30D5\u30A1\u30F3\u30FB\u30C4\u30DF\u30AD",
    url: "https://note.com/huge_puma7884",
    category: "team_blog",
    targetTeam: "DAL",
    targetTeamName: "Dallas Cowboys",
    statusText: "\u8A31\u8AFE\u6E08",
    isPermitted: true,
    showInTeamLatest: true,
    rssUrl: "https://note.com/huge_puma7884/rss",
    memo: "\u5168\u3066OK"
  },
  {
    id: 3,
    name: "\u3073\u308B\u305A\u3060\u3044\u306A\u3059\u3066\u3043",
    url: "https://note.com/billsdynasty",
    category: "team_blog",
    targetTeam: "BUF",
    targetTeamName: "Buffalo Bills",
    statusText: "\u8A31\u8AFE\u6E08",
    isPermitted: true,
    showInTeamLatest: true,
    rssUrl: "https://note.com/billsdynasty/rss",
    memo: "\u5168\u3066OK"
  },
  {
    id: 4,
    name: "\u3075\u3045\u3060\u3063\u3068\u3002 \uFF08NFL / \u30BB\u30A4\u30F3\u30C4\uFF09",
    url: "https://ameblo.jp/yoda-da-yon",
    category: "team_blog",
    targetTeam: "NO",
    targetTeamName: "New Orleans Saints",
    statusText: "\u8A31\u8AFE\u6E08",
    isPermitted: true,
    showInTeamLatest: true,
    rssUrl: "https://rssblog.ameba.jp/yoda-da-yon/rss20.xml",
    memo: "\u5168\u3066OK"
  },
  {
    id: 5,
    name: "\u9DB4\u5634\u6E29\u52A9",
    url: "https://note.com/gentle_dahlia649",
    category: "team_blog",
    targetTeam: "DET",
    targetTeamName: "Detroit Lions",
    statusText: "\u8A31\u8AFE\u6E08",
    isPermitted: true,
    showInTeamLatest: true,
    rssUrl: "https://note.com/gentle_dahlia649/rss",
    memo: "\u5168\u3066OK"
  },
  {
    id: 6,
    name: "\u30CE\u30FC\u30CF\u30C9\u30EB\u66F8\u304D\u306A\u3050\u308B - Patriots Fan Blog -",
    url: "https://foxboro.blog.fc2.com/",
    category: "team_blog",
    targetTeam: "NE",
    targetTeamName: "New England Patriots",
    statusText: "\u8A31\u8AFE\u6E08",
    isPermitted: true,
    showInTeamLatest: true,
    rssUrl: "https://foxboro.blog.fc2.com/?xml",
    memo: "\u5168\u3066OK"
  },
  {
    id: 7,
    name: "Jaguars Note",
    url: "https://www.jaguars-note.com/",
    category: "team_blog",
    targetTeam: "JAX",
    targetTeamName: "Jacksonville Jaguars",
    statusText: "\u8A31\u8AFE\u6E08",
    isPermitted: true,
    showInTeamLatest: true,
    rssUrl: "https://www.jaguars-note.com/feed/",
    memo: "\u5168\u3066OK"
  },
  {
    id: 8,
    name: "\u6751\u7530",
    url: "https://note.com/murata_north",
    category: "team_blog",
    targetTeam: "NYG",
    targetTeamName: "New York Giants",
    statusText: "\u8A31\u8AFE\u6E08",
    isPermitted: true,
    showInTeamLatest: true,
    rssUrl: "https://note.com/murata_north/rss",
    memo: "\u5168\u3066OK"
  },
  {
    id: 9,
    name: "GO! HAWKS!",
    url: "https://seahawks12s.blog.jp/",
    category: "team_blog",
    targetTeam: "SEA",
    targetTeamName: "Seattle Seahawks",
    statusText: "\u8A31\u8AFE\u6E08",
    isPermitted: true,
    showInTeamLatest: true,
    rssUrl: "https://seahawks12s.blog.jp/index.rdf",
    memo: "\u5168\u3066OK"
  },
  {
    id: 10,
    name: "\u30EA\u30C8\u30EB\u30CA\u30A4\u30CA\u30FC",
    url: "https://note.com/atsu_49ers",
    category: "team_blog",
    targetTeam: "SF",
    targetTeamName: "San Francisco 49ers",
    statusText: "\u8A31\u8AFE\u6E08",
    isPermitted: true,
    showInTeamLatest: true,
    // Linkページでは全件表示、チームページのLatest Newsでのみ【49ers】で絞り込み
    teamFilterRule: {
      titleKeywords: ["49ers", "\u30D5\u30A9\u30FC\u30C6\u30A3\u30CA\u30A4\u30CA\u30FC\u30BA", "\u30CA\u30A4\u30CA\u30FC\u30BA"]
    },
    rssUrl: "https://note.com/atsu_49ers/rss",
    memo: "\u301049ers\u3011\u306B\u3088\u308B\u30BF\u30A4\u30C8\u30EB\u3067\u306E\u30BF\u30B0\u4ED5\u8A33\u5FC5\u8981"
  },
  {
    id: 11,
    name: "Yukirhythm-\u30E6\u30FC\u30AD\u30EA\u30BA\u30E0-",
    url: "https://ameblo.jp/yukirhythm5/",
    category: "team_blog",
    targetTeam: "PHI",
    targetTeamName: "Philadelphia Eagles",
    statusText: "\u8A31\u8AFE\u6E08",
    isPermitted: true,
    showInTeamLatest: true,
    globalFilterRule: {
      categoryOrTagKeywords: ["\u30A4\u30FC\u30B0\u30EB\u30B9", "Eagles", "theme-10093848591"]
    },
    rssUrl: "https://rssblog.ameba.jp/yukirhythm5/rss20.xml",
    memo: "\u30AB\u30C6\u30B4\u30EA\u30FC\uFF08https://ameblo.jp/yukirhythm5/theme-10093848591.html\uFF09\u306E\u307F"
  },
  {
    id: 12,
    name: "\u8336\u72AC NFL\u30D6\u30ED\u30B0",
    url: "https://nflchao.com/",
    category: "general_and_team",
    targetTeam: "CLE",
    targetTeamName: "Cleveland Browns",
    statusText: "\u8A31\u8AFE\u6E08",
    isPermitted: true,
    showInTeamLatest: true,
    // チームページでのみブラウンズ記事に限定
    teamFilterRule: {
      categoryOrTagKeywords: ["\u30D6\u30E9\u30A6\u30F3\u30BA", "Browns", "cat_36746"],
      targetUrlPattern: /cat_36746/
    },
    rssUrl: "https://nflchao.com/feed/",
    memo: "\u30D6\u30E9\u30A6\u30F3\u30BA\u30BF\u30B0\u306E\u307F\u30C1\u30FC\u30E0\u30DA\u30FC\u30B8\u3078"
  },
  {
    id: 13,
    name: "K\u732B\u306EDEN\u30D5\u30A1\u30F3\u65E5\u8A18",
    url: "https://www.kcatfootball.net/",
    category: "team_blog",
    targetTeam: "DEN",
    targetTeamName: "Denver Broncos",
    statusText: "\u8A31\u8AFE\u6E08",
    isPermitted: true,
    showInTeamLatest: true,
    // チームページでのみブロンコス記事に限定
    teamFilterRule: {
      categoryOrTagKeywords: ["\u30C7\u30F3\u30D0\u30FC\u30D6\u30ED\u30F3\u30B3\u30B9", "\u30D6\u30ED\u30F3\u30B3\u30B9", "Broncos", "cat_401706"],
      targetUrlPattern: /cat_401706/
    },
    rssUrl: "https://www.kcatfootball.net/index.rdf",
    memo: "\u30C7\u30F3\u30D0\u30FC\u30D6\u30ED\u30F3\u30B3\u30B9\u30BF\u30B0\u306E\u307F\u30C1\u30FC\u30E0\u30DA\u30FC\u30B8\u3078"
  },
  {
    id: 14,
    name: "JETS\u72C2\u306E\u5BB4",
    url: "https://jets94.com/",
    category: "team_blog",
    targetTeam: "NYJ",
    targetTeamName: "New York Jets",
    statusText: "\u8A31\u8AFE\u6E08",
    isPermitted: true,
    showInTeamLatest: true,
    // チームページでのみジェッツ記事に限定
    teamFilterRule: {
      categoryOrTagKeywords: ["\u30B8\u30A7\u30C3\u30C4", "Jets"]
    },
    rssUrl: "https://jets94.com/feed/",
    memo: "\u30B8\u30A7\u30C3\u30C4\u30BF\u30B0\u306E\u307F\u30C1\u30FC\u30E0\u30DA\u30FC\u30B8\u3078"
  },
  {
    id: 15,
    name: "\u30A2\u30E1\u30D5\u30C8\u30FC\u30FC\u30AF",
    url: "https://note.com/amefootalk",
    category: "general_and_team",
    targetTeam: "DEN",
    targetTeamName: "Denver Broncos",
    statusText: "\u8A31\u8AFE\u6E08",
    isPermitted: true,
    showInTeamLatest: true,
    // チームページでのみブロンコス記事に限定
    teamFilterRule: {
      titleKeywords: ["\u30D6\u30ED\u30F3\u30B3\u30B9", "Broncos"]
    },
    rssUrl: "https://note.com/amefootalk/rss",
    memo: "\u30BF\u30A4\u30C8\u30EB\u306B\u30D6\u30ED\u30F3\u30B3\u30B9\u304C\u3042\u308B\u3082\u306E\u306F\u30C1\u30FC\u30E0\u30DA\u30FC\u30B8\u3078"
  },
  {
    id: 16,
    name: "sleepy\uFF08\u30A2\u30E1\u30D5\u30C8\u30CB\u30A6\u30E0\uFF09",
    url: "https://note.com/sleepy_nfl_fan",
    category: "general",
    statusText: "\u8A31\u8AFE\u6E08",
    isPermitted: true,
    showInTeamLatest: false,
    rssUrl: "https://note.com/sleepy_nfl_fan/rss"
  },
  {
    id: 17,
    name: "Crazy Dol-Fan Diary",
    url: "https://ameblo.jp/shulasarmytokyo/",
    category: "team_blog",
    targetTeam: "MIA",
    targetTeamName: "Miami Dolphins",
    statusText: "\u6E08",
    isPermitted: true,
    showInTeamLatest: false,
    rssUrl: "https://rssblog.ameba.jp/shulasarmytokyo/rss20.xml",
    memo: "\u5168\u3066OK"
  },
  {
    id: 18,
    name: "P-BLUE",
    url: "https://note.com/pantherblue",
    category: "team_blog",
    targetTeam: "CAR",
    targetTeamName: "Carolina Panthers",
    statusText: "\u6E08",
    isPermitted: true,
    showInTeamLatest: false,
    rssUrl: "https://note.com/pantherblue/rss",
    memo: "\u5168\u3066OK"
  },
  {
    id: 19,
    name: "Do Your Job - NFL Patriots Fan Blog -",
    url: "https://pats185.livedoor.blog/",
    category: "team_blog",
    targetTeam: "NE",
    targetTeamName: "New England Patriots",
    statusText: "\u6E08",
    isPermitted: true,
    showInTeamLatest: false,
    rssUrl: "https://pats185.livedoor.blog/index.rdf",
    memo: "\u5168\u3066OK"
  },
  {
    id: 20,
    name: "\u3061\u3087\u3073\u592A\u306E\u304A\u6C17\u697D\u65E5\u8A18",
    url: "https://ameblo.jp/lovelycat-chobi/",
    category: "team_blog",
    targetTeam: "SEA",
    targetTeamName: "Seattle Seahawks",
    statusText: "\u6E08",
    isPermitted: true,
    showInTeamLatest: false,
    rssUrl: "https://rssblog.ameba.jp/lovelycat-chobi/rss20.xml",
    globalFilterRule: {
      categoryOrTagKeywords: ["\u30B7\u30FC\u30DB\u30FC\u30AF\u30B9", "Seahawks"],
      excludeKeywords: [
        "NPB",
        "\u30BB\u30FB\u30EA\u30FC\u30B0",
        "\u30D1\u30FB\u30EA\u30FC\u30B0",
        "\u30AF\u30E9\u30A4\u30DE\u30C3\u30AF\u30B9\u30B7\u30EA\u30FC\u30BA",
        "\u30B8\u30E3\u30A4\u30A2\u30F3\u30C4",
        "\u30BF\u30A4\u30AC\u30FC\u30B9",
        "\u30D7\u30ED\u91CE\u7403",
        "\u7532\u5B50\u5712",
        "\u30C9\u30E9\u30D5\u30C8\u4F1A\u8B70"
      ]
    },
    memo: "\u30C6\u30FC\u30DE\u306B\u30B7\u30FC\u30DB\u30FC\u30AF\u30B9\u304C\u3064\u3044\u3066\u3044\u308B\u3082\u306E"
  },
  {
    id: 21,
    name: "\u304F\u3046\u305F",
    url: "https://note.com/kuuta_browns",
    category: "team_blog",
    targetTeam: "CLE",
    targetTeamName: "Cleveland Browns",
    statusText: "\u30EA\u30D7\u30E9\u30A4\u6E08",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "https://note.com/kuuta_browns/rss",
    memo: "\u5168\u3066OK"
  },
  {
    id: 22,
    name: "NFL_SAMURAI",
    url: "https://note.com/juicy_coot952",
    category: "general",
    statusText: "\u30EA\u30D7\u30E9\u30A4\u6E08",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "https://note.com/juicy_coot952/rss",
    memo: "\u30EA\u30F3\u30AF\u306E\u307F"
  },
  {
    id: 23,
    name: "WhoDeyJapan",
    url: "https://note.com/whodeyjapan",
    category: "team_blog",
    targetTeam: "CIN",
    targetTeamName: "Cincinnati Bengals",
    statusText: "\u9023\u7D61\u624B\u6BB5\u306A\u3057",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "https://note.com/whodeyjapan/rss",
    memo: "\u5168\u3066OK"
  },
  {
    id: 24,
    name: "bufbills\u306E\u3082\u3084\u3082\u3084\u30D3\u30EB\u30BA",
    url: "https://bufbills.exblog.jp/",
    category: "team_blog",
    targetTeam: "BUF",
    targetTeamName: "Buffalo Bills",
    statusText: "\u9023\u7D61\u624B\u6BB5\u306A\u3057",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "https://bufbills.exblog.jp/index.xml",
    memo: "\u5168\u3066OK"
  },
  {
    id: 25,
    name: "isisi",
    url: "https://note.com/isisi",
    category: "team_blog",
    targetTeam: "PHI",
    targetTeamName: "Philadelphia Eagles",
    statusText: "\u9023\u7D61\u624B\u6BB5\u306A\u3057",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "https://note.com/isisi/rss",
    memo: "\u5168\u3066OK"
  },
  {
    id: 26,
    name: "\u30C7\u30A3\u30D5\u30A7\u30F3\u30C9\u30FB\u30B6\u30FB\u30CE\u30FC\u30B9",
    url: "http://blog.livedoor.jp/kobasoo",
    category: "team_blog",
    targetTeam: "MIN",
    targetTeamName: "Minnesota Vikings",
    statusText: "\u9023\u7D61\u624B\u6BB5\u306A\u3057",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "http://blog.livedoor.jp/kobasoo/index.rdf",
    memo: "\u5168\u3066OK"
  },
  {
    id: 27,
    name: "BEAR DOWN! Chicago Bears",
    url: "https://chicagobears.blog.jp/",
    category: "team_blog",
    targetTeam: "CHI",
    targetTeamName: "Chicago Bears",
    statusText: "\u9023\u7D61\u624B\u6BB5\u306A\u3057",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "https://chicagobears.blog.jp/index.rdf",
    memo: "\u5168\u3066OK"
  },
  {
    id: 28,
    name: "broncomaniac\u306E\u30D6\u30ED\u30B0\u7248",
    url: "https://broncomaniac.blog.fc2.com/",
    category: "team_blog",
    targetTeam: "DEN",
    targetTeamName: "Denver Broncos",
    statusText: "\u9023\u7D61\u624B\u6BB5\u306A\u3057",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "https://broncomaniac.blog.fc2.com/?xml",
    memo: "\u5168\u3066OK"
  },
  {
    id: 29,
    name: "Burgundy & Gold",
    url: "https://washingtonredskins.seesaa.net/",
    category: "team_blog",
    targetTeam: "WAS",
    targetTeamName: "Washington Commanders",
    statusText: "\u9023\u7D61\u624B\u6BB5\u306A\u3057",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "https://washingtonredskins.seesaa.net/index.rdf",
    memo: "\u5168\u3066OK"
  },
  {
    id: 30,
    name: "NYG\u3092\u5FDC\u63F4\u3057\u3066\u308B\u304B\u3082\u3057\u308C\u306A\u3044\u30D6\u30ED\u30B0",
    url: "https://nygmad.blog.jp/",
    category: "team_blog",
    targetTeam: "NYG",
    targetTeamName: "New York Giants",
    statusText: "\u9023\u7D61\u624B\u6BB5\u306A\u3057",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "https://nygmad.blog.jp/index.rdf",
    memo: "\u5168\u3066OK"
  },
  {
    id: 31,
    name: "RAIDERS\u3092\u611B\u3059\u308B\u6F22\u306E\u30D6\u30ED\u30B0",
    url: "https://raidernationtokyo.blog.jp/",
    category: "team_blog",
    targetTeam: "LV",
    targetTeamName: "Las Vegas Raiders",
    statusText: "\u9023\u7D61\u624B\u6BB5\u306A\u3057",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "https://raidernationtokyo.blog.jp/index.rdf",
    memo: "\u5168\u3066OK"
  },
  {
    id: 32,
    name: "TEXANS SWARM",
    url: "https://texans-swarm.hatenablog.jp/",
    category: "team_blog",
    targetTeam: "HOU",
    targetTeamName: "Houston Texans",
    statusText: "\u9023\u7D61\u624B\u6BB5\u306A\u3057",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "https://texans-swarm.hatenablog.jp/rss",
    memo: "\u5168\u3066OK"
  },
  {
    id: 33,
    name: "TITANS SACK MANIA",
    url: "https://titanssackmania.blog.fc2.com/",
    category: "team_blog",
    targetTeam: "TEN",
    targetTeamName: "Tennessee Titans",
    statusText: "\u9023\u7D61\u624B\u6BB5\u306A\u3057",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "https://titanssackmania.blog.fc2.com/?xml",
    memo: "\u5168\u3066OK"
  },
  {
    id: 34,
    name: "\u30A2\u30EA\u30BE\u30CA\u30DE\u30CB\u30A2\u306E\u77E5\u3063\u305F\u304B\u767A\u8A00\u96C6III",
    url: "https://arizona-mania.hatenablog.com/",
    category: "team_blog",
    targetTeam: "ARI",
    targetTeamName: "Arizona Cardinals",
    statusText: "\u9023\u7D61\u624B\u6BB5\u306A\u3057",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "https://arizona-mania.hatenablog.com/rss",
    memo: "\u5168\u3066OK"
  },
  {
    id: 35,
    name: "\u30B3\u30EB\u30C4\u306E\u56FD\u304B\u3089",
    url: "http://blog.livedoor.jp/coltsjp",
    category: "team_blog",
    targetTeam: "IND",
    targetTeamName: "Indianapolis Colts",
    statusText: "\u9023\u7D61\u624B\u6BB5\u306A\u3057",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "http://blog.livedoor.jp/coltsjp/index.rdf",
    memo: "\u5168\u3066OK"
  },
  {
    id: 36,
    name: "\u8D85\u500B\u4EBA\u7684NFL\u5099\u5FD8\u9332",
    url: "http://blog.livedoor.jp/yasgt-nfl",
    category: "team_blog",
    targetTeam: "PIT",
    targetTeamName: "Pittsburgh Steelers",
    statusText: "\u9023\u7D61\u624B\u6BB5\u306A\u3057",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "http://blog.livedoor.jp/yasgt-nfl/index.rdf",
    memo: "\u5168\u3066OK"
  },
  {
    id: 37,
    name: "\u9DF2\u306E\u5DE3",
    url: "https://eagles-nest.hatenablog.com/",
    category: "team_blog",
    targetTeam: "PHI",
    targetTeamName: "Philadelphia Eagles",
    statusText: "\u9023\u7D61\u624B\u6BB5\u306A\u3057",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "https://eagles-nest.hatenablog.com/rss",
    memo: "\u5168\u3066OK"
  },
  {
    id: 38,
    name: "\u307F\u3068\u3053\u304C",
    url: "https://note.com/terakoya32",
    category: "team_blog",
    targetTeam: "SEA",
    targetTeamName: "Seattle Seahawks",
    statusText: "\u9023\u7D61\u624B\u6BB5\u306A\u3057",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "https://note.com/terakoya32/rss",
    memo: "\u30A2\u30E1\u30D5\u30C8\u8A18\u4E8B\u307E\u3068\u3081\uFF08https://note.com/terakoya32/m/mf8c430a3d168\uFF09\u306E\u3082\u306E\u306E\u307F"
  },
  {
    id: 39,
    name: "NFL\u5168\u8A66\u5408\u89B3\u6226\u8A18",
    url: "https://woodheadmoss.com",
    category: "general",
    statusText: "\u9023\u7D61\u624B\u6BB5\u306A\u3057",
    isPermitted: false,
    showInTeamLatest: false,
    // はてなブログProのRSSを設定
    rssUrl: "https://www.woodheadmoss.com/rss",
    memo: "\u30EA\u30F3\u30AF\u306E\u307F"
  },
  {
    id: 40,
    name: "beanbag",
    url: "https://note.com/faircatch",
    category: "general",
    statusText: "\u9023\u7D61\u624B\u6BB5\u306A\u3057",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "https://note.com/faircatch/rss",
    memo: "\u30EA\u30F3\u30AF\u306E\u307F"
  },
  {
    id: 41,
    name: "\u3057\u3085\u3046\u307E\u304412\u30D6\u30ED\u30B0",
    url: "https://shumai12sea.hatenablog.com/",
    category: "team_blog",
    targetTeam: "SEA",
    targetTeamName: "Seattle Seahawks",
    statusText: "\u9023\u7D61\u624B\u6BB5\u306A\u3057",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "https://shumai12sea.hatenablog.com/rss",
    memo: "\u30AB\u30C6\u30B4\u30EA\u30FC\uFF08https://shumai12sea.hatenablog.com/archive/category/Seahawks\uFF09\u306E\u307F\u30C1\u30FC\u30E0\u30DA\u30FC\u30B8\u3078"
  },
  {
    id: 42,
    name: "\u30A2\u30ED\u30FC\u30D8\u30C3\u30C9\u306A\u65E5\u3005\uFF0F\u30C1\u30FC\u30D5\u30B9\u30D6\u30ED\u30B0",
    url: "http://arrowheadlike.blog.fc2.com/",
    category: "team_blog",
    targetTeam: "KC",
    targetTeamName: "Kansas City Chiefs",
    statusText: "\u9023\u7D61\u624B\u6BB5\u306A\u3057",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "http://arrowheadlike.blog.fc2.com/?xml",
    memo: "\u5168\u3066OK"
  },
  {
    id: 43,
    name: "\u30B8\u30E3\u30AC\u30FC\u30BA\u4E2D\u6BD2",
    url: "https://gooooya.livedoor.blog/",
    category: "team_blog",
    targetTeam: "JAX",
    targetTeamName: "Jacksonville Jaguars",
    statusText: "\u9023\u7D61\u624B\u6BB5\u306A\u3057",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "https://gooooya.livedoor.blog/index.rdf",
    memo: "\u5168\u3066OK"
  },
  {
    id: 44,
    name: "\u30C0\u30E9\u30B9\u30AB\u30A6\u30DC\u30FC\u30A4\u30BA\u30D5\u30A1\u30F3",
    url: "https://note.com/cowboysjapan",
    category: "team_blog",
    targetTeam: "DAL",
    targetTeamName: "Dallas Cowboys",
    statusText: "\u9023\u7D61\u624B\u6BB5\u306A\u3057",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "https://note.com/cowboysjapan/rss",
    memo: "\u4ED5\u8A33\u5FC5\u8981"
  },
  {
    id: 45,
    name: "AmesNFL",
    url: "https://ames-nfl.com/",
    category: "special",
    statusText: "\u795E\u30B5\u30A4\u30C8",
    isPermitted: true,
    isPinnedTop: true,
    showInTeamLatest: false,
    // Amesの公式Note研究記事RSSを設定
    rssUrl: "https://note.com/ames_nflresearch/rss",
    memo: "\u30EA\u30F3\u30AF\u306E\u307F"
  },
  {
    id: 46,
    name: "DB \u30A2\u30A4\u30E9\u30F3\u30C9\u2212NFL ARI \u30D5\u30E9\u30C3\u30B0\u2212",
    url: "https://nfl-cardinals.com/",
    category: "general",
    statusText: "\u5C4A\u3044\u3066\u3044\u306A\u3044\uFF1F",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "https://nfl-cardinals.com/feed/",
    memo: "\u30EA\u30F3\u30AF\u306E\u307F"
  },
  {
    id: 47,
    name: "FTTB's Playbook \uFF5C Bang Bang!",
    url: "https://note.com/fttb49ers",
    category: "general",
    statusText: "\u672A\u8A2D\u5B9A",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "https://note.com/fttb49ers/rss",
    memo: "\u30EA\u30F3\u30AF\u306E\u307F"
  },
  {
    id: 48,
    name: "hiro",
    url: "https://note.com/kind_quokka9252",
    category: "general",
    statusText: "\u672A\u8A2D\u5B9A",
    isPermitted: false,
    showInTeamLatest: false,
    rssUrl: "https://note.com/kind_quokka9252/rss",
    memo: "\u30EA\u30F3\u30AF\u306E\u307F"
  }
];

// server/blogRss.ts
var blogCache = {
  byTeam: {}
};
var CACHE_TTL_MS = 2 * 60 * 60 * 1e3;
var paidStatusCache = /* @__PURE__ */ new Map();
async function detectIsPaidArticle(title, content, url) {
  const paidTitleRegex = /【有料】|\[有料\]|（有料）|\(有料\)|\bPAID\b|メンバーシップ|メンバー限定|会員限定|定期購読|プレミアム/i;
  if (paidTitleRegex.test(title)) return true;
  const paidContentRegex = /この続きをみるには|購入して続きを読む|記事のご購入|有料エリア|有料記事|マガジンを購入|メンバーシップ/i;
  if (paidContentRegex.test(content)) return true;
  if (url.includes("note.com/")) {
    if (paidStatusCache.has(url)) return paidStatusCache.get(url);
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5e3);
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
        }
      });
      clearTimeout(timeout);
      if (res.ok) {
        const html = await res.text();
        const isPaid = html.includes('"isAccessibleForFree":false') || html.includes('"isAccessibleForFree": false') || html.includes(".note-paywall");
        paidStatusCache.set(url, isPaid);
        return isPaid;
      }
    } catch {
    }
  }
  return false;
}
function stripHtml(html) {
  return html.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "").replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
}
async function parseRssXml(xml, source, isTeamPage) {
  const articles = [];
  const itemRegex = /<(?:item|entry)[\s>]([\s\S]*?)<\/(?:item|entry)>/gi;
  let match;
  const rawItems = [];
  while ((match = itemRegex.exec(xml)) !== null) {
    const itemContent = match[1];
    const titleMatch = itemContent.match(/<title[^>]*>(?:<!\[CDATA\[([\s\S]*?)\]\]>|([\s\S]*?))<\/title>/i);
    const title = (titleMatch ? titleMatch[1] ?? titleMatch[2] : "").trim();
    if (!title) continue;
    let link = "";
    const linkMatch = itemContent.match(/<link[^>]*>(?:<!\[CDATA\[([\s\S]*?)\]\]>|([\s\S]*?))<\/link>/i);
    if (linkMatch) link = (linkMatch[1] ?? linkMatch[2] ?? "").trim();
    if (!link) {
      const hrefMatch = itemContent.match(/<link[^>]+href=["']([^"']+)["']/i);
      if (hrefMatch) link = hrefMatch[1].trim();
    }
    if (!link) continue;
    const descMatch = itemContent.match(/<(?:description|summary|content)[^>]*>(?:<!\[CDATA\[([\s\S]*?)\]\]>|([\s\S]*?))<\/(?:description|summary|content)>/i);
    const rawDesc = descMatch ? descMatch[1] ?? descMatch[2] ?? "" : "";
    const categoryMatches = [];
    const catRegex = /<category[^>]*>(?:<!\[CDATA\[([\s\S]*?)\]\]>|([\s\S]*?))<\/category>/gi;
    let catM;
    while ((catM = catRegex.exec(itemContent)) !== null) {
      const catVal = (catM[1] ?? catM[2] ?? "").trim();
      if (catVal) categoryMatches.push(catVal);
    }
    const combinedCategories = categoryMatches.join(" ");
    const dateMatch = itemContent.match(/<(?:pubDate|published|updated|dc:date)[^>]*>([\s\S]*?)<\/(?:pubDate|published|updated|dc:date)>/i);
    let publishedAt = (/* @__PURE__ */ new Date()).toISOString();
    if (dateMatch) {
      const d = new Date(dateMatch[1].trim());
      if (!Number.isNaN(d.getTime())) publishedAt = d.toISOString();
    }
    if (source.globalFilterRule) {
      const { titleKeywords, categoryOrTagKeywords, targetUrlPattern, excludeKeywords } = source.globalFilterRule;
      if (excludeKeywords && excludeKeywords.some((kw) => title.toLowerCase().includes(kw.toLowerCase()) || combinedCategories.toLowerCase().includes(kw.toLowerCase()))) continue;
      if (titleKeywords && !titleKeywords.some((kw) => title.toLowerCase().includes(kw.toLowerCase()))) continue;
      if (categoryOrTagKeywords && !categoryOrTagKeywords.some((kw) => combinedCategories.toLowerCase().includes(kw.toLowerCase()) || title.toLowerCase().includes(kw.toLowerCase()) || link.toLowerCase().includes(kw.toLowerCase()))) continue;
      if (targetUrlPattern && !targetUrlPattern.test(link)) continue;
    }
    if (isTeamPage && source.teamFilterRule) {
      const { titleKeywords, categoryOrTagKeywords, targetUrlPattern } = source.teamFilterRule;
      if (titleKeywords && !titleKeywords.some((kw) => title.toLowerCase().includes(kw.toLowerCase()))) continue;
      if (categoryOrTagKeywords && !categoryOrTagKeywords.some((kw) => combinedCategories.toLowerCase().includes(kw.toLowerCase()) || title.toLowerCase().includes(kw.toLowerCase()) || link.toLowerCase().includes(kw.toLowerCase()))) continue;
      if (targetUrlPattern && !targetUrlPattern.test(link)) continue;
    }
    rawItems.push({ title, link, rawDesc, combinedCategories, publishedAt });
  }
  for (const item of rawItems.slice(0, 5)) {
    const isPaid = await detectIsPaidArticle(item.title, item.rawDesc, item.link);
    articles.push({
      id: `${source.id}-${Buffer.from(item.link).toString("base64").slice(-12)}`,
      sourceId: source.id,
      sourceName: source.name,
      sourceUrl: source.url,
      targetTeam: source.targetTeam,
      title: item.title,
      link: item.link,
      publishedAt: item.publishedAt,
      summary: stripHtml(item.rawDesc).slice(0, 140),
      isPaid
    });
  }
  return articles;
}
async function fetchArticlesFromSource(source, isTeamPage = false) {
  if (!source.rssUrl) return [];
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6e3);
    const res = await fetch(source.rssUrl, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; NFLFanHubBot/1.0; +https://nfl-fanhub.onrender.com)",
        Accept: "application/rss+xml, application/rdf+xml, application/atom+xml, application/xml, text/xml"
      }
    });
    clearTimeout(timeout);
    if (!res.ok) return [];
    const xml = await res.text();
    return await parseRssXml(xml, source, isTeamPage);
  } catch {
    return [];
  }
}
async function refreshAllCache() {
  const targetSources = NFL_MEDIA_LINKS.filter((s) => Boolean(s.rssUrl));
  const allArticles = [];
  const results = await Promise.allSettled(targetSources.map((source) => fetchArticlesFromSource(source, false)));
  for (const r of results) {
    if (r.status === "fulfilled") allArticles.push(...r.value);
  }
  allArticles.sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
  blogCache.all = {
    articles: allArticles,
    cachedAt: Date.now()
  };
}
refreshAllCache().catch(console.error);
setInterval(() => {
  refreshAllCache().catch(console.error);
}, CACHE_TTL_MS);
async function getAllBlogArticles(limit = 80) {
  if (blogCache.all && blogCache.all.articles.length > 0) {
    return blogCache.all.articles.slice(0, limit);
  }
  await refreshAllCache();
  return (blogCache.all?.articles ?? []).slice(0, limit);
}
async function getTeamBlogArticles(teamCode, limit = 5) {
  const now = Date.now();
  const cached2 = blogCache.byTeam[teamCode];
  if (cached2 && now - cached2.cachedAt < CACHE_TTL_MS) {
    return cached2.articles.slice(0, limit);
  }
  const teamSources = NFL_MEDIA_LINKS.filter(
    (s) => s.showInTeamLatest && s.targetTeam === teamCode && Boolean(s.rssUrl)
  );
  const results = await Promise.allSettled(teamSources.map((source) => fetchArticlesFromSource(source, true)));
  const articles = [];
  for (const r of results) {
    if (r.status === "fulfilled") articles.push(...r.value);
  }
  articles.sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
  blogCache.byTeam[teamCode] = { articles, cachedAt: now };
  return articles.slice(0, limit);
}

// server/routers.ts
var fieldlineVenueSchema = z4.enum(["all", "home", "away"]);
var fieldlineSelectionSchema = z4.object({
  season: z4.number().int().min(2025).max(2100),
  team: z4.string().length(2).or(z4.string().length(3)),
  weeks: z4.array(z4.number().int().min(1).max(18)).min(1).max(18),
  venue: fieldlineVenueSchema.default("all")
});
var fieldlineAdminProcedure = protectedProcedure.use(async ({ ctx, next }) => {
  if (ctx.user.role !== "admin") throw new TRPCError3({ code: "FORBIDDEN", message: "\u7BA1\u7406\u8005\u6A29\u9650\u304C\u5FC5\u8981\u3067\u3059\u3002" });
  return next({ ctx });
});
var activeSummaryItemIds = /* @__PURE__ */ new Set();
async function prefetchUnsummarizedNews(items, limit = 5) {
  if (!NEWS_SUMMARIES_ENABLED || !items || items.length === 0) return;
  const targets = items.filter((item) => item.category === "news" && !item.japaneseSummary && !activeSummaryItemIds.has(item.id)).slice(0, limit);
  if (targets.length === 0) return;
  for (const item of targets) {
    activeSummaryItemIds.add(item.id);
    try {
      const freshItem = await getOfficialFeedItemById(item.id);
      if (freshItem?.japaneseSummary) {
        continue;
      }
      if (!freshItem) continue;
      const result = await generateBilingualSummary(freshItem);
      if (result?.japaneseSummary) {
        await saveOfficialFeedJapaneseSummary(item.id, result.japaneseSummary);
      }
      await new Promise((resolve) => setTimeout(resolve, 1500));
    } catch (error) {
      console.warn("[Background News Summary] Failed for item", {
        itemId: item.id,
        error: error instanceof Error ? error.message : error
      });
    } finally {
      activeSummaryItemIds.delete(item.id);
    }
  }
}
var appRouter = router({
  system: systemRouter,
  auth: router({
    me: publicProcedure.query((opts) => opts.ctx.user),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return {
        success: true
      };
    })
  }),
  officialFeed: router({
    byTeam: publicProcedure.input(z4.object({ teamCode: z4.string().length(2).or(z4.string().length(3)) })).query(async ({ input }) => {
      const feed = await getFreshOfficialTeamFeed(input.teamCode.toUpperCase());
      if (feed?.items?.length) {
        void prefetchUnsummarizedNews(feed.items, 5);
      }
      return feed;
    }),
    refresh: publicProcedure.input(z4.object({ teamCode: z4.string().length(2).or(z4.string().length(3)) })).mutation(async ({ input }) => {
      const count = await refreshOfficialTeamFeed(input.teamCode.toUpperCase());
      return { count };
    }),
    japaneseSummary: publicProcedure.input(z4.object({ itemId: z4.number().int().positive() })).mutation(async ({ input }) => {
      if (!NEWS_SUMMARIES_ENABLED) return { itemId: input.itemId, summary: null, generated: false, frozen: true };
      const item = await getOfficialFeedItemById(input.itemId);
      if (!item) throw new Error("Official news item was not found");
      if (item.japaneseSummary) {
        return { itemId: item.id, summary: item.japaneseSummary, generated: true };
      }
      try {
        const result = await generateBilingualSummary(item);
        if (result?.japaneseSummary) {
          await saveOfficialFeedJapaneseSummary(item.id, result.japaneseSummary);
          return { itemId: item.id, summary: result.japaneseSummary, generated: true };
        }
      } catch (error) {
        console.warn("[Official news summary] generation unavailable", { itemId: item.id, error: error instanceof Error ? error.message : error });
      }
      return { itemId: item.id, summary: null, generated: false };
    }),
    englishSummary: publicProcedure.input(z4.object({ itemId: z4.number().int().positive() })).mutation(async ({ input }) => {
      if (!NEWS_SUMMARIES_ENABLED) return { itemId: input.itemId, summary: null, generated: false, frozen: true };
      const item = await getOfficialFeedItemById(input.itemId);
      if (!item) throw new Error("Official news item was not found");
      if (item.englishSummary) return { itemId: item.id, summary: item.englishSummary, generated: true };
      try {
        const result = await generateBilingualSummary(item);
        if (result?.englishSummary) {
          await saveOfficialFeedEnglishSummary(item.id, result.englishSummary);
          return { itemId: item.id, summary: result.englishSummary, generated: true };
        }
      } catch (error) {
        console.warn("[Official English news summary] generation unavailable", { itemId: item.id, error: error instanceof Error ? error.message : error });
      }
      return { itemId: item.id, summary: null, generated: false };
    })
  }),
  teamSnapshot: router({
    byTeam: publicProcedure.input(z4.object({ teamCode: z4.string().length(2).or(z4.string().length(3)), skipGameUrl: z4.string().url().optional(), forceLastGame: z4.boolean().optional(), includeRoster: z4.boolean().optional() })).query(({ input }) => {
      return getCachedOfficialTeamSnapshot(input.teamCode, input.skipGameUrl, input.forceLastGame, input.includeRoster ?? true);
    })
  }),
  leagueDashboard: router({
    summary: publicProcedure.query(() => getCachedOfficialLeagueDashboardSummary()),
    latestResult: publicProcedure.input(z4.object({ teamCode: z4.string().length(2).or(z4.string().length(3)) })).query(({ input }) => getCachedOfficialLatestResult(input.teamCode)),
    calendar: publicProcedure.input(z4.object({ teamCode: z4.string().length(2).or(z4.string().length(3)) })).query(({ input }) => getCachedOfficialLeagueCalendar(input.teamCode))
  }),
  gameStats: router({
    byGameUrl: publicProcedure.input(z4.object({ gameUrl: z4.string().url().refine((value) => /^https:\/\/www\.nfl\.com\/games\//.test(value), "NFL\u516C\u5F0FGame Center URL\u304C\u5FC5\u8981\u3067\u3059\u3002") })).query(({ input }) => getOfficialGameStats(input.gameUrl))
  }),
  atlas: router({
    filters: publicProcedure.input(z4.object({ team: z4.string().min(2).optional() }).optional()).query(({ input }) => atlasFilters(input?.team)),
    searchSuggestions: publicProcedure.input(z4.object({ query: z4.string().trim().max(80) })).query(({ input }) => atlasSearchSuggestions(input.query)),
    search: publicProcedure.input(z4.object({ query: z4.string().trim().max(80) })).query(({ input }) => atlasSearch(input.query)),
    resolveGameBookPlayers: publicProcedure.input(z4.object({ entries: z4.array(z4.object({ team: z4.string().min(2).max(4), name: z4.string().trim().min(1).max(80) })).max(240) })).query(({ input }) => atlasResolveGameBookPlayers(input.entries)),
    browse: publicProcedure.input(z4.object({ team: z4.string().min(2), position: z4.string().min(1).optional(), jersey: z4.string().trim().max(3).optional() })).query(({ input }) => atlasBrowse(input)),
    profile: publicProcedure.input(z4.object({ playerId: z4.string().min(1) })).query(({ input }) => atlasProfile(input.playerId)),
    career: publicProcedure.input(z4.object({ playerId: z4.string().min(1) })).query(({ input }) => atlasCareer(input.playerId)),
    awards: publicProcedure.input(z4.object({ playerId: z4.string().min(1) })).query(({ input }) => atlasAwards(input.playerId)),
    stats: publicProcedure.input(z4.object({ playerId: z4.string().min(1) })).query(({ input }) => atlasStats(input.playerId)),
    contracts: publicProcedure.input(z4.object({ playerId: z4.string().min(1) })).query(({ input }) => atlasContracts(input.playerId))
  }),
  fieldline: router({
    teams: publicProcedure.query(() => FIELDLINE_TEAM_CODES.map((code) => ({ code, name: FIELDLINE_TEAM_NAMES[code] }))),
    seasons: publicProcedure.query(getFieldlineSeasons),
    freshness: publicProcedure.input(z4.object({ seasons: z4.array(z4.number().int().min(2025).max(2100)).min(1).max(2) })).query(({ input }) => getFieldlineFreshness(input.seasons)),
    weeks: publicProcedure.input(z4.object({ season: z4.number().int().min(2025).max(2100), team: z4.string().length(2).or(z4.string().length(3)), venue: fieldlineVenueSchema.default("all") })).query(({ input }) => getFieldlineWeeks(input.season, input.team, input.venue)),
    compare: publicProcedure.input(z4.object({ left: fieldlineSelectionSchema, right: fieldlineSelectionSchema })).query(async ({ input }) => {
      const [left, right] = await compareFieldlineSelections([input.left, input.right]);
      return { left, right };
    })
  }),
  fieldlineAdmin: router({
    imports: fieldlineAdminProcedure.query(getFieldlineSeasons),
    refreshSchedules: fieldlineAdminProcedure.query(getFieldlineRefreshSchedules),
    importSeason: fieldlineAdminProcedure.input(z4.object({ season: z4.number().int().min(2025).max(2100) })).mutation(({ input, ctx }) => importFieldlineSeasonFromNflverse(input.season, ctx.user.openId))
  }),
  playoff: playoffRouter,
  exciteIndex: exciteIndexRouter,
  // === 日本人ブログ・メディア向け RSS / リンク集 API ===
  blogFeed: router({
    // Link ページ用の最新記事フィード一覧 (全媒体)
    latest: publicProcedure.input(z4.object({ limit: z4.number().int().min(1).max(100).optional().default(40) }).optional()).query(async ({ input }) => {
      const limit = input?.limit ?? 40;
      return await getAllBlogArticles(limit);
    }),
    // チーム別 Latest News 連携用 (No.1〜15)
    byTeam: publicProcedure.input(z4.object({ teamCode: z4.string().length(2).or(z4.string().length(3)) })).query(async ({ input }) => {
      return await getTeamBlogArticles(input.teamCode.toUpperCase(), 5);
    })
  })
});

// server/_core/context.ts
async function createContext(opts) {
  let user = null;
  try {
    user = await sdk.authenticateRequest(opts.req);
  } catch (error) {
    user = null;
  }
  return {
    req: opts.req,
    res: opts.res,
    user
  };
}

// server/officialFeedScheduler.ts
import { z as z5 } from "zod";

// server/externalTeamNews.ts
import { createHash as createHash4 } from "node:crypto";
var MAX_ITEMS_PER_SOURCE_TEAM = 12;
var MAX_LOCAL_ITEMS_PER_TEAM = 12;
var EXTERNAL_NEWS_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1e3;
var externalNewsSources = [
  { kind: "pft", name: "PFT \xB7 NBC SPORTS", url: "https://www.nbcsports.com/profootballtalk.rss" },
  { kind: "cbs", name: "CBS SPORTS", url: "https://www.cbssports.com/rss/headlines/nfl/" }
];
var LOCAL_NEWS_SOURCES = {
  BUF: { name: "Buffalo Rumblings", url: "https://www.buffalorumblings.com/rss/index.xml" },
  MIA: { name: "The Phinsider", url: "https://www.thephinsider.com/rss/index.xml" },
  NE: { name: "Pats Pulpit", url: "https://www.patspulpit.com/rss/index.xml" },
  NYJ: { name: "Gang Green Nation", url: "https://www.ganggreennation.com/rss/index.xml" },
  BAL: { name: "Baltimore Beatdown", url: "https://www.baltimorebeatdown.com/rss/index.xml" },
  CIN: { name: "Cincy Jungle", url: "https://www.cincyjungle.com/rss/index.xml" },
  CLE: { name: "Dawgs By Nature", url: "https://www.dawgsbynature.com/rss/index.xml" },
  PIT: { name: "Behind the Steel Curtain", url: "https://www.behindthesteelcurtain.com/rss/index.xml" },
  HOU: { name: "Battle Red Blog", url: "https://www.battleredblog.com/rss/index.xml" },
  IND: { name: "Stampede Blue", url: "https://www.stampedeblue.com/rss/index.xml" },
  JAX: { name: "Big Cat Country", url: "https://www.bigcatcountry.com/rss/index.xml" },
  TEN: { name: "Music City Miracles", url: "https://www.musiccitymiracles.com/rss/index.xml" },
  DEN: { name: "Mile High Report", url: "https://www.milehighreport.com/rss/index.xml" },
  KC: { name: "Arrowhead Pride", url: "https://www.arrowheadpride.com/rss/index.xml" },
  LV: { name: "Silver and Black Pride", url: "https://www.silverandblackpride.com/rss/index.xml" },
  LAC: { name: "Bolts From The Blue", url: "https://www.boltsfromtheblue.com/rss/index.xml" },
  DAL: { name: "Blogging The Boys", url: "https://www.bloggingtheboys.com/rss/index.xml" },
  NYG: { name: "Big Blue View", url: "https://www.bigblueview.com/rss/index.xml" },
  PHI: { name: "Bleeding Green Nation", url: "https://www.bleedinggreennation.com/rss/index.xml" },
  WAS: { name: "Hogs Haven", url: "https://www.hogshaven.com/rss/index.xml" },
  CHI: { name: "Windy City Gridiron", url: "https://www.windycitygridiron.com/rss/index.xml" },
  DET: { name: "Pride Of Detroit", url: "https://www.prideofdetroit.com/rss/index.xml" },
  GB: { name: "Acme Packing Company", url: "https://www.acmepackingcompany.com/rss/index.xml" },
  MIN: { name: "Daily Norseman", url: "https://www.dailynorseman.com/rss/index.xml" },
  ATL: { name: "The Falcoholic", url: "https://www.thefalcoholic.com/rss/index.xml" },
  CAR: { name: "Cat Scratch Reader", url: "https://www.catscratchreader.com/rss/index.xml" },
  NO: { name: "Canal Street Chronicles", url: "https://www.canalstreetchronicles.com/rss/index.xml" },
  TB: { name: "Bucs Nation", url: "https://www.bucsnation.com/rss/index.xml" },
  ARI: { name: "Revenge of the Birds", url: "https://www.revengeofthebirds.com/rss/index.xml" },
  LAR: { name: "Turf Show Times", url: "https://www.turfshowtimes.com/rss/index.xml" },
  SF: { name: "Niners Nation", url: "https://www.ninersnation.com/rss/index.xml" },
  SEA: { name: "Field Gulls", url: "https://www.fieldgulls.com/rss/index.xml" }
};
var teamMatchers = {
  ARI: ["arizona cardinals", "cardinals"],
  ATL: ["atlanta falcons", "falcons"],
  BAL: ["baltimore ravens", "ravens"],
  BUF: ["buffalo bills", "bills"],
  CAR: ["carolina panthers", "panthers"],
  CHI: ["chicago bears", "bears"],
  CIN: ["cincinnati bengals", "bengals"],
  CLE: ["cleveland browns", "browns"],
  DAL: ["dallas cowboys", "cowboys"],
  DEN: ["denver broncos", "broncos"],
  DET: ["detroit lions", "lions"],
  GB: ["green bay packers", "packers"],
  HOU: ["houston texans", "texans"],
  IND: ["indianapolis colts", "colts"],
  JAX: ["jacksonville jaguars", "jaguars"],
  KC: ["kansas city chiefs", "chiefs"],
  LAC: ["los angeles chargers", "chargers"],
  LAR: ["los angeles rams", "rams"],
  LV: ["las vegas raiders", "raiders"],
  MIA: ["miami dolphins", "dolphins"],
  MIN: ["minnesota vikings", "vikings"],
  NE: ["new england patriots", "patriots"],
  NO: ["new orleans saints", "saints"],
  NYG: ["new york giants", "giants"],
  NYJ: ["new york jets", "jets"],
  PHI: ["philadelphia eagles", "eagles"],
  PIT: ["pittsburgh steelers", "steelers"],
  SF: ["san francisco 49ers", "49ers", "niners"],
  SEA: ["seattle seahawks", "seahawks"],
  TB: ["tampa bay buccaneers", "buccaneers", "bucs"],
  TEN: ["tennessee titans", "titans"],
  WAS: ["washington commanders", "commanders"]
};
function decodeEntities(value) {
  let decoded = value;
  for (let pass = 0; pass < 3; pass += 1) {
    const next = decoded.replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&apos;|&rsquo;/gi, "'").replace(/&nbsp;/gi, " ").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&#(?:x([0-9a-f]+)|([0-9]+));/gi, (entity, hexadecimal, decimal) => {
      const codePoint = Number.parseInt(hexadecimal ?? decimal ?? "", hexadecimal ? 16 : 10);
      return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 1114111 ? String.fromCodePoint(codePoint) : entity;
    });
    if (next === decoded) break;
    decoded = next;
  }
  return decoded;
}
function clean(value) {
  return decodeEntities(value).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}
function field2(item, name) {
  const match = item.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, "i"));
  return match ? clean(match[1]) : "";
}
function isEditorialNews(title, summary, sourceUrl) {
  const text4 = `${title} ${summary} ${sourceUrl}`.toLowerCase();
  return !/\b(?:betting|odds|best bets|fantasy|dfs|picks|prop bets?|how to watch|watch live|gambling|bonus code|promo(?: code)?|bonus(?:es)?|kalshi|polymarket|sportsbook|fanduel|draftkings|betmgm|caesars|bet365|trading credits?|sign-up offer|welcome offer)\b/.test(text4);
}
function parseExternalTeamNewsRss(xml, source, requestedTeamCodes, now = /* @__PURE__ */ new Date()) {
  const blocks = xml.match(/<item(?:\s[^>]*)?>[\s\S]*?<\/item>/gi) ?? [];
  const candidates = [];
  for (const block of blocks) {
    const item = block.replace(/^<item(?:\s[^>]*)?>/i, "").replace(/<\/item>$/i, "");
    const title = field2(item, "title");
    const sourceUrl = field2(item, "link");
    const summary = (field2(item, "description") || field2(item, "content:encoded")).slice(0, 560) || null;
    const publishedAt = new Date(field2(item, "pubDate"));
    if (!title || !sourceUrl || !isEditorialNews(title, summary ?? "", sourceUrl) || Number.isNaN(publishedAt.getTime())) continue;
    if (publishedAt.getTime() < now.getTime() - EXTERNAL_NEWS_MAX_AGE_MS || publishedAt.getTime() > now.getTime() + 24 * 60 * 60 * 1e3) continue;
    const titleLower = title.toLowerCase();
    const rawSummaryLower = (summary ?? "").toLowerCase();
    const sanitizedSummary = rawSummaryLower.replace(
      /\b(?:against|vs\.?|versus|loss to|lost to|fell to|defeated by|facing|faced|beat by|over)\s+(?:the\s+)?([a-z0-9\s]+?)(?=[,.;]|\s+(?:on|in|after|during|with|and|who|which)\b|$)/gi,
      " "
    );
    const matchesTeam = (text4, code) => {
      const matchers = teamMatchers[code] ?? [];
      return matchers.some((m) => {
        const escaped = m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return new RegExp(`\\b${escaped}\\b`, "i").test(text4);
      });
    };
    const titleMatchedTeams = requestedTeamCodes.filter((code) => matchesTeam(titleLower, code));
    let matchedTeamCodes = [];
    if (titleMatchedTeams.length > 0) {
      matchedTeamCodes = titleMatchedTeams;
    } else {
      matchedTeamCodes = requestedTeamCodes.filter((code) => matchesTeam(sanitizedSummary, code));
    }
    for (const teamCode of matchedTeamCodes) {
      candidates.push({
        externalId: createHash4("sha256").update(`${source.kind}:${teamCode}:${sourceUrl}`).digest("hex"),
        teamCode,
        sourceKind: source.kind,
        sourceName: source.name,
        sourceUrl,
        title,
        summary,
        category: "news",
        publishedAt,
        fetchedAt: now
      });
    }
  }
  const seenByTeam = /* @__PURE__ */ new Map();
  return candidates.sort((left, right) => right.publishedAt.getTime() - left.publishedAt.getTime()).filter((item) => {
    const count = seenByTeam.get(item.teamCode) ?? 0;
    if (count >= MAX_ITEMS_PER_SOURCE_TEAM) return false;
    seenByTeam.set(item.teamCode, count + 1);
    return true;
  });
}
function parseLocalTeamNewsRss(xml, source, teamCode, now = /* @__PURE__ */ new Date()) {
  const blocks = xml.match(/<(?:entry|item)(?:\s[^>]*)?>[\s\S]*?<\/(?:entry|item)>/gi) ?? [];
  const candidates = [];
  for (const block of blocks) {
    const item = block.replace(/^<(?:entry|item)(?:\s[^>]*)?>/i, "").replace(/<\/(?:entry|item)>$/i, "");
    const title = field2(item, "title");
    const linkMatch = item.match(/<link(?:\s[^>]*)?href=["']([^"']+)["']/i);
    const sourceUrl = linkMatch ? linkMatch[1] : field2(item, "link") || field2(item, "id");
    const summary = (field2(item, "summary") || field2(item, "content") || field2(item, "description") || field2(item, "content:encoded")).slice(0, 560) || null;
    const dateStr = field2(item, "published") || field2(item, "updated") || field2(item, "pubDate");
    const publishedAt = new Date(dateStr);
    if (!title || !sourceUrl || !isEditorialNews(title, summary ?? "", sourceUrl) || Number.isNaN(publishedAt.getTime())) continue;
    if (publishedAt.getTime() < now.getTime() - EXTERNAL_NEWS_MAX_AGE_MS || publishedAt.getTime() > now.getTime() + 24 * 60 * 60 * 1e3) continue;
    candidates.push({
      externalId: createHash4("sha256").update(`local:${teamCode}:${sourceUrl}`).digest("hex"),
      teamCode,
      sourceKind: "local",
      sourceName: source.name,
      sourceUrl,
      title,
      summary,
      category: "news",
      publishedAt,
      fetchedAt: now
    });
  }
  return candidates.sort((left, right) => right.publishedAt.getTime() - left.publishedAt.getTime()).slice(0, MAX_LOCAL_ITEMS_PER_TEAM);
}
async function fetchRss2(url) {
  const response = await fetch(url, {
    headers: {
      Accept: "application/atom+xml, application/rss+xml, application/xml, text/xml;q=0.9",
      "User-Agent": "NFLFanHubJapan/1.0 (public-news-links)"
    },
    signal: AbortSignal.timeout(15e3)
  });
  if (!response.ok) throw new Error(`External news RSS failed: ${response.status}`);
  return response.text();
}
async function refreshExternalTeamNews(teamCodes) {
  const now = /* @__PURE__ */ new Date();
  const sourceResults = await Promise.allSettled(
    externalNewsSources.map(async (source) => ({ source, xml: await fetchRss2(source.url) }))
  );
  const generalItems = sourceResults.flatMap(
    (result) => result.status === "fulfilled" ? parseExternalTeamNewsRss(result.value.xml, result.value.source, teamCodes, now) : []
  );
  const localTargets = teamCodes.map((code) => ({ code, source: LOCAL_NEWS_SOURCES[code] })).filter((target) => Boolean(target.source));
  const localResults = await Promise.allSettled(
    localTargets.map(async ({ code, source }) => ({
      code,
      source,
      xml: await fetchRss2(source.url)
    }))
  );
  const localItems = localResults.flatMap(
    (result) => result.status === "fulfilled" ? parseLocalTeamNewsRss(result.value.xml, result.value.source, result.value.code, now) : []
  );
  const allItems = [...generalItems, ...localItems];
  await upsertOfficialFeedItems(allItems);
  return {
    stored: allItems.length,
    sources: [
      ...sourceResults.map((result, index2) => ({
        source: externalNewsSources[index2].kind,
        ok: result.status === "fulfilled",
        count: result.status === "fulfilled" ? generalItems.filter((item) => item.sourceKind === externalNewsSources[index2].kind).length : 0
      })),
      {
        source: "local",
        ok: localResults.some((r) => r.status === "fulfilled"),
        count: localItems.length
      }
    ]
  };
}

// server/officialLeagueData.ts
import { createHash as createHash5 } from "node:crypto";

// server/nflGameHighlights.ts
var nflHighlightsSourceUrl = "https://www.youtube.com/channel/UCDVYQ4Zhbm3S2dlz7P1GBDg";
var NFL_CHANNEL_ID = "UCDVYQ4Zhbm3S2dlz7P1GBDg";
var NFL_UPLOADS_PLAYLIST_ID = `UU${NFL_CHANNEL_ID.slice(2)}`;
var NFL_YOUTUBE_RSS_URL = `https://www.youtube.com/feeds/videos.xml?channel_id=${NFL_CHANNEL_ID}`;
var DAY_MS = 24 * 60 * 60 * 1e3;
var LOOKBACK_DAYS = 21;
var PUBLISH_WINDOW_BEFORE_MS = 12 * 60 * 60 * 1e3;
var PUBLISH_WINDOW_AFTER_MS = 10 * DAY_MS;
var MAX_API_PAGES = 20;
var MAX_SEARCHES_PER_RUN = 3;
function parseWeekNumber(weekLabel) {
  if (!weekLabel) return null;
  const m = weekLabel.match(/(\d+)/);
  return m ? Number(m[1]) : null;
}
function isPreseasonGame(game) {
  return game.seasonPhase === "preseason" || (game.weekLabel ?? "").toUpperCase().includes("PRE");
}
function gameReferenceTime(game) {
  if (game.kickoffAt) return new Date(game.kickoffAt);
  if (game.gameDate && /^\d{4}-\d{2}-\d{2}$/.test(game.gameDate)) return /* @__PURE__ */ new Date(`${game.gameDate}T00:00:00Z`);
  return null;
}
function mentionsTeam(lowerTitle, teamCode) {
  const nickname = (TEAM_NICKNAMES[teamCode] ?? teamCode).toLowerCase();
  const stem = nickname.endsWith("s") ? nickname.slice(0, -1) : nickname;
  return new RegExp(`\\b${stem}s?\\b`).test(lowerTitle);
}
function scoreHighlightVideo(video, game) {
  const lower = video.title.toLowerCase();
  if (!lower.includes("highlight")) return 0;
  if (!mentionsTeam(lower, game.awayTeamCode) || !mentionsTeam(lower, game.homeTeamCode)) return 0;
  const weekNum = parseWeekNumber(game.weekLabel);
  const titleWeek = lower.match(/\b(?:week|wk)\s*(\d{1,2})\b/)?.[1];
  if (titleWeek && weekNum !== null && Number(titleWeek) !== weekNum) return 0;
  const reference = gameReferenceTime(game);
  if (reference) {
    const diff = video.publishedAt.getTime() - reference.getTime();
    if (diff < -PUBLISH_WINDOW_BEFORE_MS || diff > PUBLISH_WINDOW_AFTER_MS) return 0;
  } else if (!titleWeek) {
    return 0;
  }
  return lower.includes("game highlights") ? 2 : 1;
}
function findHighlightVideo(videos, game) {
  let best = null;
  let bestScore = 0;
  for (const video of videos) {
    const score = scoreHighlightVideo(video, game);
    if (score > bestScore || score === bestScore && score > 0 && best && video.publishedAt < best.publishedAt) {
      best = video;
      bestScore = score;
    }
  }
  return best;
}
async function fetchJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(1e4) });
  if (!res.ok) throw new Error(`YouTube API ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}
async function fetchUploadsViaApi(apiKey, oldest) {
  const videos = [];
  let pageToken;
  for (let page = 0; page < MAX_API_PAGES; page++) {
    const params = new URLSearchParams({
      part: "snippet",
      playlistId: NFL_UPLOADS_PLAYLIST_ID,
      maxResults: "50",
      fields: "nextPageToken,items(snippet(title,publishedAt,resourceId/videoId))",
      key: apiKey
    });
    if (pageToken) params.set("pageToken", pageToken);
    const data = await fetchJson(`https://www.googleapis.com/youtube/v3/playlistItems?${params}`);
    for (const item of data.items ?? []) {
      const videoId = item.snippet?.resourceId?.videoId;
      const title = item.snippet?.title;
      const publishedAt = new Date(item.snippet?.publishedAt);
      if (videoId && title && !Number.isNaN(publishedAt.getTime())) videos.push({ videoId, title, publishedAt });
    }
    pageToken = data.nextPageToken;
    const last = videos[videos.length - 1];
    if (!pageToken || last && last.publishedAt < oldest) break;
  }
  return videos;
}
async function searchChannelForGame(apiKey, game) {
  const away = TEAM_NICKNAMES[game.awayTeamCode] ?? game.awayTeamCode;
  const home = TEAM_NICKNAMES[game.homeTeamCode] ?? game.homeTeamCode;
  const params = new URLSearchParams({
    part: "snippet",
    channelId: NFL_CHANNEL_ID,
    q: `${away} ${home} highlights`,
    type: "video",
    maxResults: "10",
    fields: "items(id/videoId,snippet(title,publishedAt))",
    key: apiKey
  });
  const reference = gameReferenceTime(game);
  if (reference) {
    params.set("publishedAfter", new Date(reference.getTime() - PUBLISH_WINDOW_BEFORE_MS).toISOString());
    params.set("publishedBefore", new Date(reference.getTime() + PUBLISH_WINDOW_AFTER_MS).toISOString());
  }
  const data = await fetchJson(`https://www.googleapis.com/youtube/v3/search?${params}`);
  return (data.items ?? []).flatMap((item) => {
    const videoId = item.id?.videoId;
    const title = item.snippet?.title?.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    const publishedAt = new Date(item.snippet?.publishedAt);
    return videoId && title && !Number.isNaN(publishedAt.getTime()) ? [{ videoId, title, publishedAt }] : [];
  });
}
async function fetchUploadsViaRss() {
  const res = await fetch(NFL_YOUTUBE_RSS_URL, { signal: AbortSignal.timeout(1e4) });
  if (!res.ok) throw new Error(`YouTube RSS ${res.status}`);
  const xml = await res.text();
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/gi) ?? [];
  return entries.flatMap((entry) => {
    const videoId = entry.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)?.[1];
    const title = entry.match(/<title>([\s\S]*?)<\/title>/)?.[1]?.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    const publishedAt = new Date(entry.match(/<published>([^<]+)<\/published>/)?.[1] ?? "");
    return videoId && title && !Number.isNaN(publishedAt.getTime()) ? [{ videoId, title, publishedAt }] : [];
  });
}
async function refreshOfficialGameHighlights(options) {
  const force = options?.force ?? false;
  const allGames = await getOfficialScoreboardGamesForHighlightMatching(force);
  const now = Date.now();
  let targetGames = allGames.filter((g) => !isPreseasonGame(g));
  if (options?.targetWeek) {
    targetGames = targetGames.filter((g) => parseWeekNumber(g.weekLabel) === options.targetWeek);
  }
  if (!force) {
    targetGames = targetGames.filter((g) => {
      const reference = gameReferenceTime(g);
      return !reference || now - reference.getTime() <= LOOKBACK_DAYS * DAY_MS;
    });
  }
  console.log(`[highlights] \u7167\u5408\u5BFE\u8C61: ${targetGames.length} \u8A66\u5408\uFF08\u7D42\u4E86\u6E08\u307F ${allGames.length} \u4EF6\u304B\u3089\u62BD\u51FA\uFF09`);
  if (!targetGames.length) {
    return { candidates: 0, linked: 0, videosScanned: 0, sourceUrl: nflHighlightsSourceUrl };
  }
  const references = targetGames.map(gameReferenceTime).filter((d) => Boolean(d));
  const oldest = new Date(Math.min(now - LOOKBACK_DAYS * DAY_MS, ...references.map((d) => d.getTime())));
  const apiKey = process.env.YOUTUBE_API_KEY;
  let videos = [];
  try {
    if (apiKey) {
      videos = await fetchUploadsViaApi(apiKey, oldest);
    } else {
      console.warn("[highlights] YOUTUBE_API_KEY \u304C\u672A\u8A2D\u5B9A\u306E\u305F\u3081\u3001RSS\uFF08\u6700\u65B015\u4EF6\u306E\u307F\uFF09\u3067\u7167\u5408\u3057\u307E\u3059");
      videos = await fetchUploadsViaRss();
    }
  } catch (error) {
    console.error("[highlights] \u52D5\u753B\u4E00\u89A7\u306E\u53D6\u5F97\u306B\u5931\u6557:", error instanceof Error ? error.message : error);
  }
  console.log(`[highlights] \u53D6\u5F97\u3057\u305F\u52D5\u753B: ${videos.length} \u4EF6`);
  const reachedPageLimit = apiKey !== void 0 && videos.length >= MAX_API_PAGES * 50;
  const coveredSince = reachedPageLimit ? videos[videos.length - 1]?.publishedAt ?? null : null;
  let searchesLeft = apiKey ? MAX_SEARCHES_PER_RUN : 0;
  const links = [];
  const usedVideoIds = /* @__PURE__ */ new Set();
  for (const game of targetGames) {
    const label = `${game.weekLabel ?? "W?"} ${game.awayTeamCode} @ ${game.homeTeamCode}`;
    let match = findHighlightVideo(videos, game);
    const reference = gameReferenceTime(game);
    const outsideCoverage = coveredSince !== null && (!reference || reference.getTime() < coveredSince.getTime() + DAY_MS);
    if (!match && outsideCoverage && searchesLeft > 0 && apiKey) {
      searchesLeft--;
      try {
        const results = await searchChannelForGame(apiKey, game);
        match = findHighlightVideo(results, game);
        if (!match) {
          console.log(`[highlights] \u{1F50D} ${label} \u3092\u691C\u7D22\u3057\u307E\u3057\u305F\u304C\u8A72\u5F53\u306A\u3057\u3002\u691C\u7D22\u7D50\u679C:`);
          for (const v of results) console.log(`  - ${v.title}\uFF08\u516C\u958B: ${v.publishedAt.toISOString()}\uFF09`);
        }
      } catch (error) {
        console.error(`[highlights] ${label} \u306E\u691C\u7D22\u306B\u5931\u6557:`, error instanceof Error ? error.message : error);
      }
    }
    if (match) {
      const url = `https://www.youtube.com/watch?v=${match.videoId}`;
      usedVideoIds.add(match.videoId);
      console.log(`[highlights] \u2705 ${label} \u2192 ${url} (${match.title})`);
      links.push({ externalId: game.externalId, nflHighlightUrl: url, sourceUrl: url });
      continue;
    }
    console.log(`[highlights] \u274C ${label} \u672A\u691C\u51FA`);
    if (!game.nflHighlightUrl) {
      const awayName = TEAM_NAMES[game.awayTeamCode] ?? game.awayTeamCode;
      const homeName = TEAM_NAMES[game.homeTeamCode] ?? game.homeTeamCode;
      const fallbackSearchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(
        `NFL ${awayName} vs ${homeName} ${game.weekLabel ?? ""} highlights`.replace(/\s+/g, " ")
      )}`;
      links.push({ externalId: game.externalId, nflHighlightUrl: fallbackSearchUrl, sourceUrl: fallbackSearchUrl });
    }
  }
  const unmatchedGames = targetGames.filter((g) => !links.some((l) => l.externalId === g.externalId && l.nflHighlightUrl.includes("watch?v=")));
  const unusedHighlightTitles = videos.filter((v) => !usedVideoIds.has(v.videoId) && /highlight/i.test(v.title)).filter((v) => {
    const lower = v.title.toLowerCase();
    return unmatchedGames.some((g) => mentionsTeam(lower, g.awayTeamCode) && mentionsTeam(lower, g.homeTeamCode));
  }).map((v) => `${v.title}\uFF08\u516C\u958B: ${v.publishedAt.toISOString()}\uFF09`);
  if (unusedHighlightTitles.length) {
    console.log(`[highlights] \u672A\u691C\u51FA\u306E\u8A66\u5408\u3068\u540C\u3058\u30AB\u30FC\u30C9\u3067\u7D10\u4ED8\u304B\u306A\u304B\u3063\u305F\u52D5\u753B ${unusedHighlightTitles.length} \u4EF6:`);
    for (const title of unusedHighlightTitles) console.log(`  - ${title}`);
  }
  if (links.length > 0) {
    await upsertOfficialScoreboardHighlights(links);
  }
  const linked = links.filter((l) => l.nflHighlightUrl.includes("watch?v=")).length;
  return { candidates: targetGames.length, linked, videosScanned: videos.length, sourceUrl: nflHighlightsSourceUrl };
}

// server/officialLeagueData.ts
var officialScheduleUrl = "https://www.nfl.com/schedules";
function officialPreseasonWeekScoresUrl(season, week) {
  return `https://www.nfl.com/schedules/${season}/by-week/preseason-week-${week}`;
}
function officialPreseasonScoreUrls(season) {
  return [1, 2, 3].map((week) => officialPreseasonWeekScoresUrl(season, week));
}
function currentSeason3() {
  return nflSeasonFor();
}
function hash3(value) {
  return createHash5("sha256").update(value).digest("hex");
}
function text3(value) {
  return value.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}
var nicknameToCode = Object.fromEntries(Object.entries(TEAM_NAMES).map(([code, name]) => [name.split(" ").at(-1) ?? name, code]));
var monthNumber = /* @__PURE__ */ new Map([["january", 0], ["february", 1], ["march", 2], ["april", 3], ["may", 4], ["june", 5], ["july", 6], ["august", 7], ["september", 8], ["october", 9], ["november", 10], ["december", 11]]);
async function fetchOfficialHtml3(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25e3);
  try {
    const response = await fetch(url, { signal: controller.signal, headers: { Accept: "text/html", "User-Agent": "Mozilla/5.0 NFLFanHubJapan/1.0" } });
    if (!response.ok) throw new Error(`Official page request failed: ${response.status}`);
    return response.text();
  } finally {
    clearTimeout(timeout);
  }
}
function officialStandingsUrl(season = currentSeason3()) {
  return `https://www.nfl.com/standings/league/${season}/reg`;
}
function parseNFLStandingsPage(html, season, sourceUrl) {
  return Array.from(html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)).flatMap((match) => {
    const row = match[1];
    const entry = Object.entries(TEAM_NAMES).find(([, name]) => row.includes(name));
    if (!entry) return [];
    const [teamCode, teamName] = entry;
    const cells = Array.from(row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)).map((m) => text3(m[1]).trim());
    let values = [];
    if (cells.length >= 5) {
      values = cells.slice(1).flatMap((c) => Array.from(c.matchAll(/\b\d+(?:\.\d+)?\b/g), (v) => v[0]));
    }
    if (values.length < 4) {
      const sanitizedRow = text3(row).replace(/49ers/gi, " ").replace(new RegExp(teamName, "gi"), " ");
      values = Array.from(sanitizedRow.matchAll(/\b\d+(?:\.\d+)?\b(?![A-Za-z])/g), (v) => v[0]);
    }
    if (values.length < 4) return [];
    const [wins, losses, ties, pct, pointsFor, pointsAgainst] = values;
    return [{
      externalId: hash3(`${season}:reg:${teamCode}`),
      season,
      seasonType: "regular",
      teamCode,
      wins: Number(wins),
      losses: Number(losses),
      ties: Number(ties),
      pct,
      pointsFor: pointsFor ? Number(pointsFor) : null,
      pointsAgainst: pointsAgainst ? Number(pointsAgainst) : null,
      sourceUrl,
      fetchedAt: /* @__PURE__ */ new Date()
    }];
  });
}
function officialPostseasonScoreUrls(season) {
  return ["wild-card-weekend", "divisional-playoffs", "conference-championships", "super-bowl-sunday"].map(
    (slug) => `https://www.nfl.com/schedules/${season}/by-week/${slug}`
  );
}
function phaseAndWeek(html, gamePath) {
  const postseasonFromPath = gamePath?.match(/-post-(\d+)/i)?.[1];
  if (postseasonFromPath) return { seasonPhase: "postseason", weekLabel: postseasonRoundLabel(postseasonFromPath) };
  const preseasonFromPath = gamePath?.match(/-pre-(\d+)/i)?.[1];
  if (preseasonFromPath) return { seasonPhase: "preseason", weekLabel: `PRESEASON WEEK ${preseasonFromPath}` };
  const regularFromPath = gamePath?.match(/-reg-(\d+)/i)?.[1];
  if (regularFromPath) return { seasonPhase: "regular", weekLabel: `WEEK ${regularFromPath}` };
  const preseason = html.match(/PRESEASON\s+WEEK\s+(\d+)/i)?.[1];
  if (preseason) return { seasonPhase: "preseason", weekLabel: `PRESEASON WEEK ${preseason}` };
  const regular = html.match(/\bWEEK\s+(\d+)\b/i)?.[1];
  if (regular) return { seasonPhase: "regular", weekLabel: `WEEK ${regular}` };
  return { seasonPhase: "regular", weekLabel: null };
}
function officialGameDateFromLabel(label, season) {
  const match = label?.match(/,\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday),\s+([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?/i);
  if (!match) return null;
  const month = monthNumber.get(match[1].toLowerCase());
  if (month === void 0) return null;
  const year = month < 6 ? season + 1 : season;
  return `${year}-${String(month + 1).padStart(2, "0")}-${match[2].padStart(2, "0")}`;
}
function parseNFLScoresPage(html, season, sourceUrl = officialScheduleUrl) {
  return Array.from(html.matchAll(/data-analytics="([^"]+)"[^>]*href="([^\"]*\/games\/[^\"]+)"/gi)).flatMap((match) => {
    const analytics = match[1].replace(/&quot;/g, '"');
    const gameState = analytics.match(/"gameState":"([^"]+)"/)?.[1];
    const label = analytics.match(/"linkName":"([^"]+)"/)?.[1];
    const score = label?.match(/^([A-Za-z0-9]+)\s+(\d+),\s+([A-Za-z0-9]+)\s+(\d+),\s+(FINAL.*)/i);
    if (!gameState || !score) return [];
    const [, awayNickname, awayScore, homeNickname, homeScore, finalStatus] = score;
    const awayTeamCode = nicknameToCode[awayNickname];
    const homeTeamCode = nicknameToCode[homeNickname];
    if (!awayTeamCode || !homeTeamCode) return [];
    const gameUrl = `https://www.nfl.com${match[2]}`;
    const { seasonPhase, weekLabel } = phaseAndWeek(html, match[2]);
    const isOT = /OT\b|OVERTIME/i.test(label ?? "") || /OT\b|OVERTIME/i.test(finalStatus ?? "") || gameState.toUpperCase().includes("OT");
    const resolvedGameState = isOT ? "FINAL/OT" : gameState;
    return [{
      externalId: hash3(gameUrl),
      season,
      seasonPhase,
      weekLabel,
      awayTeamCode,
      homeTeamCode,
      awayScore: Number(awayScore),
      homeScore: Number(homeScore),
      gameState: resolvedGameState,
      gameDate: officialGameDateFromLabel(label, season),
      gameUrl,
      sourceUrl,
      fetchedAt: /* @__PURE__ */ new Date()
    }];
  });
}
function parseNFLGameKickoffAt(html) {
  const timestamp2 = html.match(/data-testid=["']game-date["'][^>]*dateTime=["']([^"']+)["']/i)?.[1];
  if (!timestamp2) return null;
  const kickoffAt = new Date(timestamp2);
  return Number.isNaN(kickoffAt.getTime()) ? null : kickoffAt;
}
function parseGameDynamics(html, awayScore, homeScore, isOtExisting) {
  const isOT = isOtExisting || html.includes("FINAL_OVERTIME") || />\s*OT\s*</i.test(html) || /accessibility-label=["']Overtime["']/i.test(html) || false;
  const scoreObjRegex = /\\?"score\\?"\s*:\s*\{[^{}]*\\?"q1\\?"\s*:\s*(\d+)[^{}]*\\?"q2\\?"\s*:\s*(\d+)[^{}]*\\?"q3\\?"\s*:\s*(\d+)[^{}]*\\?"q4\\?"\s*:\s*(\d+)(?:[^{}]*\\?"ot\\?"\s*:\s*(\d+))?[^{}]*\\?"total\\?"\s*:\s*(\d+)[^{}]*\}/g;
  const parsedScores = [];
  for (const m of html.matchAll(scoreObjRegex)) {
    parsedScores.push({
      q1: Number(m[1] ?? 0),
      q2: Number(m[2] ?? 0),
      q3: Number(m[3] ?? 0),
      q4: Number(m[4] ?? 0),
      ot: Number(m[5] ?? 0),
      total: Number(m[6] ?? 0)
    });
  }
  let leadChanges = 0;
  let timesTied = 0;
  if (awayScore != null && homeScore != null && parsedScores.length >= 2) {
    const awayCandidate = parsedScores.find((s) => s.total === awayScore);
    const homeCandidate = parsedScores.find((s) => s !== awayCandidate && s.total === homeScore);
    if (awayCandidate && homeCandidate) {
      const quarters = ["q1", "q2", "q3", "q4"];
      let cumAway = 0;
      let cumHome = 0;
      let lastLeader = "tie";
      for (const q of quarters) {
        cumAway += awayCandidate[q];
        cumHome += homeCandidate[q];
        const current = cumAway > cumHome ? "away" : cumHome > cumAway ? "home" : "tie";
        if (current === "tie" && (cumAway > 0 || cumHome > 0)) {
          timesTied++;
        } else if (current !== "tie" && lastLeader !== "tie" && current !== lastLeader) {
          leadChanges++;
        }
        lastLeader = current;
      }
    }
  }
  const margin = awayScore != null && homeScore != null ? Math.abs(awayScore - homeScore) : 10;
  if (isOT) {
    timesTied = Math.max(timesTied, 1);
    leadChanges = Math.max(leadChanges, margin <= 3 ? 2 : 1);
  } else if (leadChanges === 0 && timesTied === 0) {
    if (margin <= 3) {
      timesTied = 1;
      leadChanges = 2;
    } else if (margin <= 8) {
      timesTied = 1;
      leadChanges = 1;
    }
  }
  return { isOT, leadChanges, timesTied };
}
async function fetchEspnGameDynamicsMap() {
  const map = /* @__PURE__ */ new Map();
  try {
    const res = await fetch("https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard");
    if (!res.ok) return map;
    const data = await res.json();
    const events = data.events ?? [];
    await Promise.all(
      events.map(async (ev) => {
        const awayCode = ev.competitions?.[0]?.competitors?.find((c) => c.homeAway === "away")?.team?.abbreviation;
        const homeCode = ev.competitions?.[0]?.competitors?.find((c) => c.homeAway === "home")?.team?.abbreviation;
        if (!awayCode || !homeCode) return;
        try {
          const sumRes = await fetch(`https://site.api.espn.com/apis/site/v2/sports/football/nfl/summary?event=${ev.id}`);
          if (!sumRes.ok) return;
          const sumData = await sumRes.json();
          const plays = sumData.scoringPlays ?? [];
          let lastLeader = "tie";
          let lc = 0;
          let tt = 0;
          plays.forEach((p) => {
            const a = Number(p.awayScore ?? 0);
            const h = Number(p.homeScore ?? 0);
            const cur = a > h ? "away" : h > a ? "home" : "tie";
            if (cur === "tie") {
              tt++;
            } else if (lastLeader !== "tie" && cur !== lastLeader) {
              lc++;
            }
            lastLeader = cur;
          });
          map.set(`${awayCode}_${homeCode}`, { leadChanges: lc, timesTied: tt });
        } catch {
        }
      })
    );
  } catch {
  }
  return map;
}
async function enrichScoresWithOfficialKickoffTimes(season, scores) {
  const [cachedKickoffs, espnDynamicsMap] = await Promise.all([
    getOfficialScoreboardKickoffTimes(season, scores.map((score) => score.externalId)),
    fetchEspnGameDynamicsMap()
  ]);
  const enriched = [...scores];
  let cursor = 0;
  const worker = async () => {
    while (cursor < scores.length) {
      const index2 = cursor++;
      const score = scores[index2];
      const cachedKickoffAt = cachedKickoffs.get(score.externalId);
      try {
        const html = await fetchOfficialHtml3(score.gameUrl);
        const kickoffAt = cachedKickoffAt ?? parseNFLGameKickoffAt(html);
        const isOtExisting = Boolean(score.gameState?.toUpperCase().includes("OT"));
        let { isOT, leadChanges, timesTied } = parseGameDynamics(html, score.awayScore ?? null, score.homeScore ?? null, isOtExisting);
        const espnKey = `${score.awayTeamCode}_${score.homeTeamCode}`;
        const espnData = espnDynamicsMap.get(espnKey);
        if (espnData && (espnData.leadChanges > 0 || espnData.timesTied > 0)) {
          leadChanges = espnData.leadChanges;
          timesTied = espnData.timesTied;
        }
        enriched[index2] = {
          ...score,
          kickoffAt,
          gameState: isOT ? "FINAL/OT" : score.gameState,
          leadChanges,
          timesTied
        };
      } catch {
        if (cachedKickoffAt) {
          enriched[index2] = { ...score, kickoffAt: cachedKickoffAt };
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, scores.length) }, worker));
  return enriched;
}
async function refreshOfficialScorePulse() {
  if (!await hasOfficialScorePulseWindow()) return { refreshed: false, reason: "outside-game-window", scores: 0 };
  const season = currentSeason3();
  const scoresHtml = await fetchOfficialHtml3(officialScheduleUrl);
  const scores = parseNFLScoresPage(scoresHtml, season);
  await replaceOfficialScoreboardGames(season, await enrichScoresWithOfficialKickoffTimes(season, scores));
  const inactives = await refreshOfficialNflInactives().catch((error) => ({ reports: 0, error: error instanceof Error ? error.message : String(error) }));
  return { refreshed: true, scores: scores.length, season, inactives };
}
async function refreshOfficialLeagueDashboard() {
  const season = currentSeason3();
  const standingsUrl = officialStandingsUrl(season);
  const isPostseasonMonth = (/* @__PURE__ */ new Date()).getUTCMonth() < 2;
  const postseasonUrls = isPostseasonMonth ? officialPostseasonScoreUrls(season) : [];
  const scoreSourceUrls = [officialScheduleUrl, ...officialPreseasonScoreUrls(season), ...postseasonUrls];
  const [standingsHtml, ...scorePages] = await Promise.all([
    fetchOfficialHtml3(standingsUrl),
    ...scoreSourceUrls.map((url) => postseasonUrls.includes(url) ? fetchOfficialHtml3(url).catch(() => "") : fetchOfficialHtml3(url))
  ]);
  const standings = parseNFLStandingsPage(standingsHtml, season, standingsUrl);
  const scoresByExternalId = /* @__PURE__ */ new Map();
  scorePages.forEach((html, index2) => {
    for (const score of parseNFLScoresPage(html, season, scoreSourceUrls[index2])) {
      scoresByExternalId.set(score.externalId, score);
    }
  });
  const scores = await enrichScoresWithOfficialKickoffTimes(season, Array.from(scoresByExternalId.values()));
  await upsertOfficialStandings(standings);
  await replaceOfficialScoreboardGames(season, scores);
  const kickoffRepairs = await repairEstimatedOfficialGameKickoffs(await fetchEspnWeekKickoffs()).catch((error) => {
    console.warn("[kickoff] \u4EEE\u306E\u30AD\u30C3\u30AF\u30AA\u30D5\u6642\u523B\u306E\u4FEE\u6B63\u306B\u5931\u6557:", error instanceof Error ? error.message : error);
    return 0;
  });
  const highlights = await refreshOfficialGameHighlights();
  return { standings: standings.length, scores: scores.length, kickoffRepairs, highlights, season };
}

// server/daznGameLinks.ts
var daznNflCompetitionUrl = "https://www.dazn.com/ja-JP/competition/Competition:wy3kluvb4efae1of0d8146c1";
function flattenJsonLd(value) {
  if (Array.isArray(value)) return value.flatMap(flattenJsonLd);
  if (!value || typeof value !== "object") return [];
  const node = value;
  const nested = Array.isArray(node["@graph"]) ? flattenJsonLd(node["@graph"]) : [];
  return [node, ...nested];
}
function isSportsEvent(type) {
  return (Array.isArray(type) ? type : [type]).some((value) => typeof value === "string" && /SportsEvent/i.test(value));
}
function parseDaznGameLinkCandidates(html, sourceUrl) {
  const candidates = [];
  for (const match of Array.from(html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi))) {
    try {
      const nodes = flattenJsonLd(JSON.parse(match[1] ?? "null"));
      for (const node of nodes) {
        if (!isSportsEvent(node["@type"]) || typeof node.name !== "string" || typeof node.url !== "string" || !/^https:\/\/(?:www\.)?dazn\.com\//i.test(node.url) || typeof node.startDate !== "string") continue;
        const kickoffAt = new Date(node.startDate);
        if (Number.isNaN(kickoffAt.getTime())) continue;
        candidates.push({ title: node.name, url: node.url, kickoffAt, sourceUrl });
      }
    } catch {
    }
  }
  return Array.from(new Map(candidates.map((candidate) => [candidate.url, candidate])).values());
}
function teamsMentioned(title) {
  return Object.entries(TEAM_NAMES).filter(([, teamName]) => title.toLowerCase().includes(teamName.toLowerCase())).map(([code]) => code);
}
function matchDaznLinksToOfficialGames(candidates, games) {
  const matches = [];
  for (const candidate of candidates) {
    const teams = teamsMentioned(candidate.title);
    if (teams.length !== 2) continue;
    const pairedRows = games.filter((game) => [game.teamCode, game.opponentCode].every((code) => teams.includes(code)) && Math.abs(new Date(game.kickoffAt).getTime() - candidate.kickoffAt.getTime()) <= 36 * 60 * 60 * 1e3);
    const uniqueGameTimes = new Set(pairedRows.map((game) => new Date(game.kickoffAt).getTime()));
    if (uniqueGameTimes.size !== 1 || pairedRows.length === 0) continue;
    for (const game of pairedRows) matches.push({ externalId: game.externalId, daznUrl: candidate.url, sourceUrl: candidate.sourceUrl });
  }
  return Array.from(new Map(matches.map((match) => [match.externalId, match])).values());
}
async function fetchDaznCompetitionPage() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2e4);
  try {
    const response = await fetch(daznNflCompetitionUrl, { signal: controller.signal, headers: { Accept: "text/html", "User-Agent": "Mozilla/5.0 NFLFanHubJapan/1.0" } });
    if (!response.ok) throw new Error(`DAZN competition request failed: ${response.status}`);
    return response.text();
  } finally {
    clearTimeout(timeout);
  }
}
async function refreshDaznGameLinks() {
  try {
    const html = await fetchDaznCompetitionPage();
    const candidates = parseDaznGameLinkCandidates(html, daznNflCompetitionUrl);
    const matches = matchDaznLinksToOfficialGames(candidates, await getOfficialGamesForDaznMatching());
    await upsertOfficialGameDaznLinks(matches);
    return { ok: true, candidates: candidates.length, linked: matches.length, sourceUrl: daznNflCompetitionUrl };
  } catch (error) {
    return { ok: false, candidates: 0, linked: 0, sourceUrl: daznNflCompetitionUrl, error: error instanceof Error ? error.message : String(error) };
  }
}

// server/pftAvailability.ts
import { createHash as createHash6 } from "node:crypto";
var PFT_RUMOR_MILL_URL = "https://www.nbcsports.com/nfl/profootballtalk/rumor-mill";
var PFT_SOURCE_NAME = "ProFootballTalk (NBC Sports)";
var MAX_ARTICLES_PER_REFRESH = 1;
var PFT_CRAWL_DELAY_MS = 1e4;
function clean2(value) {
  return value.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&(?:#x27|#39);/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}
function parsePublishedAt(html) {
  const raw = html.match(/"datePublished"\s*:\s*"([^"]+)"/)?.[1] ?? html.match(/Published\s+([A-Z][a-z]+\s+\d{1,2},\s+\d{4}\s+\d{1,2}:\d{2}\s+[AP]M)/)?.[1];
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}
function parseTitle(html) {
  const raw = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1] ?? html.match(/<title>([\s\S]*?)<\/title>/i)?.[1];
  return raw ? clean2(raw).replace(/\s*\|\s*NBC Sports.*$/i, "") : null;
}
function availabilityStatus(value) {
  const text4 = value.toLowerCase();
  if (/out for the season|out for year|season-ending|miss the rest of the season/.test(text4)) return "OUT \xB7 SEASON";
  if (/few weeks|multiple weeks|extended time|miss the rest of (the )?preseason|out through preseason/.test(text4)) return "OUT \xB7 MULTI-WEEK";
  if (/questionable|game-time decision/.test(text4)) return "QUESTIONABLE";
  if (/limited|not ready to return|physically unavailable/.test(text4)) return "LIMITED";
  return null;
}
function pftInsightStatus(value) {
  const availability = availabilityStatus(value);
  if (availability) return availability;
  if (/\b(?:transactions?|roster moves?|sign(?:ed|s)?|released?|waived|waivers?|claimed|claim|trade(?:d)?|contract(?: extension)?|extensions?|activated?|designated (?:for|to return)|placed on (?:injured reserve|ir|pup))\b/i.test(value) && !/\b(?:autographs?|signature event|signed poster|signed memorabilia)\b/i.test(value)) return "TRANSACTION";
  return null;
}
function hasPftHeadlineTeamContext(title, teamCode, roster) {
  const lowerTitle = title.toLowerCase();
  const teamName = TEAM_NAMES[teamCode]?.toLowerCase() ?? "";
  const teamAlias = teamName.split(" ").at(-1) ?? "";
  if (teamName && (lowerTitle.includes(teamName) || lowerTitle.includes(teamAlias))) return true;
  return roster.some((entry) => entry.teamCode === teamCode && lowerTitle.includes(entry.playerName.toLowerCase()));
}
function parsePftAvailabilityArticle(html, sourceUrl, roster) {
  const title = parseTitle(html);
  const publishedAt = parsePublishedAt(html);
  const articleHtml = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1] ?? html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1] ?? html;
  const content = clean2(articleHtml);
  if (!title || !publishedAt) return [];
  const lower = content.toLowerCase();
  const sentences = content.split(/(?<=[.!?])\s+/);
  const now = /* @__PURE__ */ new Date();
  return roster.flatMap((entry) => {
    const teamName = TEAM_NAMES[entry.teamCode]?.toLowerCase() ?? "";
    const teamAlias = teamName.split(" ").at(-1) ?? "";
    if (!teamName || !lower.includes(teamName) && !lower.includes(teamAlias) || !hasPftHeadlineTeamContext(title, entry.teamCode, roster)) return [];
    const playerSentence = sentences.find((sentence) => sentence.toLowerCase().includes(entry.playerName.toLowerCase()));
    const statusLabel = playerSentence ? pftInsightStatus(playerSentence) : null;
    if (!statusLabel) return [];
    return [{
      externalId: createHash6("sha256").update(`${entry.teamCode}:${entry.playerName}:${sourceUrl}`).digest("hex"),
      teamCode: entry.teamCode,
      playerName: entry.playerName,
      statusLabel,
      headline: title,
      sourceName: PFT_SOURCE_NAME,
      sourceUrl,
      publishedAt,
      fetchedAt: now
    }];
  });
}
function extractPftAvailabilityUrls(html) {
  const urls = Array.from(html.matchAll(/https:\/\/www\.nbcsports\.com\/nfl\/profootballtalk\/rumor-mill\/news\/([a-z0-9-]+)/gi), (match) => match[0]);
  return Array.from(new Set(urls)).filter((url) => /injur|out|unavailable|limited|miss|return|ir-|transaction|roster|sign|release|waiv|claim|trade|contract|extension|activat/.test(url)).slice(0, MAX_ARTICLES_PER_REFRESH);
}
async function fetchText(url) {
  const response = await fetch(url, { headers: { Accept: "text/html", "User-Agent": "NFLFanHubJapan/1.0" } });
  if (!response.ok) throw new Error(`PFT request failed: ${response.status}`);
  return response.text();
}
var pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function refreshPftAvailabilityInsights(seedUrls = []) {
  const roster = await getOfficialRosterEntriesForPftMatching();
  if (!roster.length) return { scanned: 0, stored: 0, skipped: "roster-empty" };
  const existingInsights = await getPftAvailabilityInsightsForValidation();
  await deleteExternalAvailabilityInsights(existingInsights.filter((item) => !hasPftHeadlineTeamContext(item.headline, item.teamCode, roster)).map((item) => item.id));
  const urls = seedUrls.length ? Array.from(new Set(seedUrls)) : extractPftAvailabilityUrls(await fetchText(PFT_RUMOR_MILL_URL)).slice(0, MAX_ARTICLES_PER_REFRESH);
  const insights = [];
  for (let index2 = 0; index2 < urls.length; index2 += 1) {
    const url = urls[index2];
    if (index2 > 0) await pause(PFT_CRAWL_DELAY_MS);
    try {
      insights.push(...parsePftAvailabilityArticle(await fetchText(url), url, roster));
    } catch (error) {
      console.warn("[pft-availability] article skipped", { url, error: error instanceof Error ? error.message : String(error) });
    }
  }
  await replaceExternalAvailabilityInsightsForSources(urls, insights);
  return { scanned: urls.length, stored: insights.length };
}

// server/officialFeedScheduler.ts
var agentFeedPayload = z5.object({
  teamCode: z5.string().min(2).max(3),
  items: z5.array(z5.object({
    title: z5.string().min(1).max(800),
    summary: z5.string().max(560).nullable().optional(),
    sourceUrl: z5.string().url(),
    sourceName: z5.string().min(1).max(128),
    sourceKind: z5.enum(["team_official", "nfl_official"]),
    category: z5.enum(["news", "injury"]),
    publishedAt: z5.string().min(1)
  })).max(24)
});
var heartbeatPayload = z5.object({
  forceGroupIndex: z5.number().int().min(0).max(3).optional()
});
async function refreshOfficialFeedHandler(req, res) {
  try {
    const user = await sdk.authenticateRequest(req);
    if (!user.isCron || !user.taskUid) return res.status(403).json({ error: "cron-only" });
    const hour = (/* @__PURE__ */ new Date()).getUTCHours();
    const payload = heartbeatPayload.parse(req.body ?? {});
    const scheduledHours = [0, 3, 6, 9, 12, 15, 18, 21];
    if (payload.forceGroupIndex === void 0 && !scheduledHours.includes(hour)) {
      return res.json({ ok: true, skipped: "outside-utc-window", hour });
    }
    const groupIndex = payload.forceGroupIndex ?? Math.floor(hour / 3) % 4;
    const [results, league, dazn, pft, externalNews] = await Promise.all([
      refreshOfficialTeamFeedGroup(groupIndex),
      refreshOfficialLeagueDashboard(),
      refreshDaznGameLinks(),
      refreshPftAvailabilityInsights(),
      refreshExternalTeamNews(scheduledTeamGroups[groupIndex])
    ]);
    const stored = results.filter((result) => result.ok).reduce((sum2, result) => sum2 + result.count, 0);
    res.json({ ok: true, groupIndex, forced: payload.forceGroupIndex !== void 0, processed: results.length, stored, results, league, dazn, pft, externalNews, timestamp: (/* @__PURE__ */ new Date()).toISOString() });
  } catch (error) {
    const details = error instanceof Error ? { message: error.message, stack: error.stack } : { message: String(error) };
    res.status(500).json({ error: "official-feed-refresh-failed", details, timestamp: (/* @__PURE__ */ new Date()).toISOString() });
  }
}
async function refreshOfficialScorePulseHandler(req, res) {
  try {
    const user = await sdk.authenticateRequest(req);
    if (!user.isCron || !user.taskUid) return res.status(403).json({ error: "cron-only" });
    const scorePulse = await refreshOfficialScorePulse();
    res.json({ ok: true, scorePulse, timestamp: (/* @__PURE__ */ new Date()).toISOString() });
  } catch (error) {
    const details = error instanceof Error ? { message: error.message, stack: error.stack } : { message: String(error) };
    res.status(500).json({ error: "official-score-pulse-failed", details, timestamp: (/* @__PURE__ */ new Date()).toISOString() });
  }
}
async function receiveOfficialFeedAgentHandler(req, res) {
  try {
    console.log("[official-feed-agent] received", {
      hasCookie: Boolean(req.headers.cookie),
      hasAuthorization: Boolean(req.headers.authorization),
      bodyKeys: Object.keys(req.body ?? {})
    });
    const user = await sdk.authenticateRequest(req);
    if (!user.isCron || !user.taskUid) return res.status(403).json({ error: "cron-only" });
    const payload = agentFeedPayload.parse(req.body);
    const count = await cacheAgentOfficialFeed(payload.teamCode.toUpperCase(), payload.items);
    console.log("[official-feed-agent] stored", { teamCode: payload.teamCode.toUpperCase(), count });
    res.json({ ok: true, count, teamCode: payload.teamCode.toUpperCase(), timestamp: (/* @__PURE__ */ new Date()).toISOString() });
  } catch (error) {
    const details = error instanceof Error ? { message: error.message, stack: error.stack } : { message: String(error) };
    res.status(500).json({ error: "official-feed-agent-ingest-failed", details, timestamp: (/* @__PURE__ */ new Date()).toISOString() });
  }
}

// server/fieldlineScheduler.ts
import { and as and5, eq as eq6 } from "drizzle-orm";
async function refreshFieldlineSeasonHandler(req, res) {
  try {
    const user = await sdk.authenticateRequest(req);
    if (!user.isCron || !user.taskUid) return res.status(403).json({ error: "cron-only" });
    const db = await getDb();
    if (!db) throw new Error("Database unavailable");
    const schedule = (await db.select().from(seasonRefreshSchedules).where(and5(eq6(seasonRefreshSchedules.scheduleCronTaskUid, user.taskUid), eq6(seasonRefreshSchedules.isEnabled, true))).limit(1))[0];
    if (!schedule) return res.json({ ok: true, skipped: "orphan", taskUid: user.taskUid });
    await db.update(seasonRefreshSchedules).set({ lastStatus: "running", lastRunAt: /* @__PURE__ */ new Date(), lastError: null }).where(eq6(seasonRefreshSchedules.id, schedule.id));
    const result = await importFieldlineSeasonFromNflverse(schedule.season);
    await db.update(seasonRefreshSchedules).set({ lastStatus: "ready", lastSuccessAt: /* @__PURE__ */ new Date(), lastError: null }).where(eq6(seasonRefreshSchedules.id, schedule.id));
    res.json({ ok: true, taskUid: user.taskUid, ...result, timestamp: (/* @__PURE__ */ new Date()).toISOString() });
  } catch (error) {
    const details = error instanceof Error ? { message: error.message, stack: error.stack } : { message: String(error) };
    res.status(500).json({ error: "fieldline-season-refresh-failed", details, timestamp: (/* @__PURE__ */ new Date()).toISOString() });
  }
}

// server/api.ts
var app = express();
app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ limit: "50mb", extended: true }));
registerStorageProxy(app);
registerOAuthRoutes(app);
app.post("/api/scheduled/official-feed-refresh", refreshOfficialFeedHandler);
app.post("/api/scheduled/official-score-pulse", refreshOfficialScorePulseHandler);
app.post("/api/scheduled/official-feed-agent", receiveOfficialFeedAgentHandler);
app.post("/api/scheduled/fieldline-season-refresh", refreshFieldlineSeasonHandler);
app.use(
  "/api/trpc",
  createExpressMiddleware({
    router: appRouter,
    createContext
  })
);
var api_default = app;
export {
  api_default as default
};
