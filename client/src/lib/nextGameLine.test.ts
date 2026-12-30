import { describe, expect, it } from "vitest";
import type { TeamSnapshot } from "@/components/OfficialGameExperience";
import { nextGameLine } from "./nextGameLine";
import { nflTeams, teamNickname } from "./nflTeams";

const now = new Date("2026-12-30T00:00:00Z");
const snapshotWith = (over: Partial<NonNullable<TeamSnapshot["nextGame"]>>) => ({
  nextGame: { opponentCode: "MIA", homeAway: "away", kickoffAt: new Date("2027-01-03T18:00:00Z"), gameState: null, awayScore: null, homeScore: null, ...over } as NonNullable<TeamSnapshot["nextGame"]>,
});

describe("ホームの次の試合の1行", () => {
  it("これからの試合は日本時間と相手を出す", () => {
    expect(nextGameLine(snapshotWith({}), now)).toBe("次は 1/4(月) 03:00 @ Dolphins");
    expect(nextGameLine(snapshotWith({ homeAway: "home" }), now)).toContain("vs Dolphins");
  });

  it("終わった試合や試合中でも、スコアと状況を出さない", () => {
    for (const gameState of ["FINAL", "LIVE"]) {
      const line = nextGameLine(snapshotWith({ kickoffAt: new Date("2026-12-26T21:30:00Z"), gameState, awayScore: 41, homeScore: 38 }), now);
      expect(line).toBe("12/27(日) の試合 @ Dolphins");
    }
  });

  it("仮の時刻は出さない", () => {
    expect(nextGameLine(snapshotWith({ kickoffAt: new Date("2027-01-03T18:00:59Z") }), now)).toBe("@ Dolphins（日時確認中）");
  });

  it("次の試合が無い時期は発表待ちと出す", () => {
    expect(nextGameLine({ nextGame: undefined }, now)).toBe("日程の発表待ち");
  });

  it("全32チームの愛称を英語で重複なく出す", () => {
    const nicknames = nflTeams.map((team) => teamNickname(team.code));
    expect(new Set(nicknames).size).toBe(32);
    expect(nicknames.every((name) => /^[A-Za-z0-9]+$/.test(name))).toBe(true);
    expect(teamNickname("SF")).toBe("49ers");
  });
});
