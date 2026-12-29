import { describe, expect, it } from "vitest";
import { glossary } from "@/data/tactics/glossaryData";
import { termOfTheDay } from "./termOfTheDay";

describe("今日の用語", () => {
  it("日本時間の0時に変わる", () => {
    const morning = termOfTheDay(new Date("2026-12-28T15:00:00Z"));
    const night = termOfTheDay(new Date("2026-12-29T14:59:59Z"));
    expect(night).toBe(morning);
    expect(termOfTheDay(new Date("2026-12-29T15:00:00Z"))).not.toBe(night);
  });

  it("全部の語を順番に回る", () => {
    const start = Date.UTC(2026, 0, 1);
    const seen = new Set(glossary.map((_, day) => termOfTheDay(new Date(start + day * 86_400_000)).id));
    expect(seen.size).toBe(glossary.length);
  });
});
