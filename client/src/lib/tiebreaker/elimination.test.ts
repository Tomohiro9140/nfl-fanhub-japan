import { describe, expect, it } from "vitest";
import schedule from "./__fixtures__/schedule-2026-week15.json";
import { findEliminatedTeams } from "./elimination";
import { calculateConferenceStandings } from "./playoffEngine";
import type { ScheduledGame } from "./types";

// 2026シーズン Week 15 終了時点の実際の日程と結果（ESPN の敗退判定 "e" と照合済み）
const games = schedule as ScheduledGame[];

function eliminatedIn(conference: "AFC" | "NFC", scenario: ScheduledGame[] = games) {
  const huntTeams = calculateConferenceStandings(conference, scenario).inTheHunt.map((seed) => seed.team);
  return [...findEliminatedTeams(conference, scenario, huntTeams)].sort();
}

describe("findEliminatedTeams", () => {
  it("eliminates 5-9 teams that can only tie the current 7th seed but lose every tiebreaker", () => {
    // HOU・LV・NYJ は全勝で 8勝9敗。NE・CLE が全敗して並んでも、カンファレンス内成績などで上に行けない
    expect(eliminatedIn("AFC")).toEqual(["BAL", "HOU", "IND", "LAC", "LV", "MIA", "NYJ", "TEN"]);
    expect(eliminatedIn("NFC")).toEqual(["ARI", "ATL", "DAL", "NO", "PHI", "TB"]);
  });

  it("keeps a team alive while some combination of results still gets it into the top 7", () => {
    expect(eliminatedIn("AFC")).not.toContain("CLE");
    expect(eliminatedIn("NFC")).not.toContain("WAS");
  });

  it("does not judge early in the season when there are too many combinations", () => {
    const preseasonState = games.map((game) => ({ ...game, outcome: undefined, isFinished: false }));
    expect(eliminatedIn("AFC", preseasonState)).toEqual([]);
  });
});
