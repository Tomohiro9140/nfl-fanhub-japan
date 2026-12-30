import type { TeamSnapshot } from "@/components/OfficialGameExperience";
import { isEstimatedKickoff } from "@shared/kickoff";
import { japaneseTeamNames } from "./nflTeams";

const day = new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric", weekday: "short", timeZone: "Asia/Tokyo" });
const dayAndTime = new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Tokyo" });

/**
 * ホームの MY TEAM に出す1行。
 * ホームにはネタバレ防止の切替がないので、スコアも「終了」「試合中」などの状況も出さない。
 */
export function nextGameLine(snapshot: Pick<TeamSnapshot, "nextGame" | "byeWeek"> | undefined, now = new Date()): string {
  const game = snapshot?.nextGame;
  if (!game) return "日程の発表待ち";
  const opponent = japaneseTeamNames[game.opponentCode] ?? game.opponentCode;
  const versus = `${game.homeAway === "away" ? "@" : "vs"} ${opponent}`;
  const kickoff = new Date(game.kickoffAt);
  // 仮の時刻は、日にちも含めて確定ではないので出さない
  if (game.kickoffAtEstimated || isEstimatedKickoff(kickoff)) return `${versus}（日時確認中）`;
  if (kickoff.getTime() <= now.getTime()) return `${day.format(kickoff)} の試合 ${versus}`;
  return `次は ${dayAndTime.format(kickoff)} ${versus}`;
}
