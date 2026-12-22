import { calculateConferenceStandings } from "./playoffEngine";
import { Conference, GameOutcome, ScheduledGame } from "./types";

/** 調べる組み合わせの上限（2^14 通り）。これを超える時期は判定を保留し「進出可能性あり」のままにする */
const MAX_ENUMERATED_GAMES = 14;

type Standing = { wins: number; losses: number; ties: number };

function pct({ wins, losses, ties }: Standing, extraWins = 0, extraLosses = 0) {
  const games = wins + losses + ties + extraWins + extraLosses;
  return games === 0 ? 0 : (wins + extraWins + ties * 0.5) / games;
}

function remainingGamesByTeam(games: ScheduledGame[]) {
  const remaining = new Map<string, number>();
  for (const game of games) {
    if (game.outcome) continue;
    remaining.set(game.homeTeam, (remaining.get(game.homeTeam) ?? 0) + 1);
    remaining.set(game.awayTeam, (remaining.get(game.awayTeam) ?? 0) + 1);
  }
  return remaining;
}

function outcomeForWinner(game: ScheduledGame, winner: string): GameOutcome {
  return game.homeTeam === winner ? "home" : "away";
}

/**
 * 残り試合の勝ち負けをすべて考えても7位以内に入れないチーム（完全敗退）を返す。
 *
 * 対象チームは残り全勝とし、最終勝率がそのチームの最高勝率と並ぶ可能性のある「競合チーム」どうしの試合だけ
 * 勝ち負けを全通り試す。競合チームがそれ以外の相手と戦う試合は、対象チームに有利なように競合チームの負けとする。
 * どの組み合わせでもタイブレーク込みで7位以内に入れなければ敗退とする（引き分けの可能性は考えない）。
 */
export function findEliminatedTeams(conference: Conference, games: ScheduledGame[], candidateTeams: string[]): Set<string> {
  const eliminated = new Set<string>();
  const remaining = remainingGamesByTeam(games);
  const current = calculateConferenceStandings(conference, games);
  const standingByTeam = new Map<string, Standing>(
    [...current.divisionWinners, ...current.wildCards, ...current.inTheHunt].map((seed) => [seed.team, seed.record])
  );
  const conferenceTeams = Array.from(standingByTeam.keys());

  for (const target of candidateTeams) {
    const targetStanding = standingByTeam.get(target);
    if (!targetStanding) continue;
    const targetMaxPct = pct(targetStanding, remaining.get(target) ?? 0);

    // 全敗しても対象チームの最高勝率を上回るチーム、全勝しても届かないチームは結果に関係しない
    const rivals = new Set(
      conferenceTeams.filter((team) => {
        if (team === target) return false;
        const standing = standingByTeam.get(team)!;
        const left = remaining.get(team) ?? 0;
        const minPct = pct(standing, 0, left);
        const maxPct = pct(standing, left);
        return minPct <= targetMaxPct && maxPct >= targetMaxPct;
      })
    );

    const baseGames: ScheduledGame[] = [];
    const openGames: number[] = [];
    for (const game of games) {
      if (game.outcome) {
        baseGames.push(game);
        continue;
      }
      if (game.homeTeam === target || game.awayTeam === target) {
        baseGames.push({ ...game, outcome: outcomeForWinner(game, target) });
      } else if (rivals.has(game.homeTeam) && rivals.has(game.awayTeam)) {
        openGames.push(baseGames.length);
        baseGames.push(game);
      } else if (rivals.has(game.homeTeam)) {
        baseGames.push({ ...game, outcome: "away" });
      } else if (rivals.has(game.awayTeam)) {
        baseGames.push({ ...game, outcome: "home" });
      } else {
        baseGames.push(game);
      }
    }

    // 組み合わせが多すぎる時期（シーズン序盤など）は判定しない
    if (openGames.length > MAX_ENUMERATED_GAMES) continue;

    let canQualify = false;
    for (let mask = 0; mask < 1 << openGames.length && !canQualify; mask++) {
      const scenario = baseGames.slice();
      openGames.forEach((index, bit) => {
        scenario[index] = { ...scenario[index], outcome: mask & (1 << bit) ? "home" : "away" };
      });
      const standings = calculateConferenceStandings(conference, scenario);
      canQualify = [...standings.divisionWinners, ...standings.wildCards].some((seed) => seed.team === target);
    }
    if (!canQualify) eliminated.add(target);
  }
  return eliminated;
}
