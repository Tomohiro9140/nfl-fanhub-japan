import { glossary } from "@/data/tactics/glossaryData";

const DAY_MS = 24 * 60 * 60 * 1000;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** Tactics の用語集から、日本時間の日付ごとに1語ずつ順番に選ぶ。 */
export function termOfTheDay(now: Date = new Date()) {
  return glossary[Math.floor((now.getTime() + JST_OFFSET_MS) / DAY_MS) % glossary.length];
}
