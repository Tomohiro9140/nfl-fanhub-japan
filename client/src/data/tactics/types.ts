/** Tactics の src/types/tactics.ts の GlossaryTerm と同じ形。 */
export type GlossaryTerm = {
  id: string;
  term: string;
  reading: string;
  match: string[];
  short: string;
};
