import { ChevronRight } from "lucide-react";
import { termOfTheDay } from "@/lib/termOfTheDay";

/** トップページの下に置く「今日の用語」。押すと NFL TACTICS（別アプリ）を開く。 */
export function TacticsCard() {
  const term = termOfTheDay();
  return (
    <a
      href="/tactics/"
      className="mt-3 block rounded-[2px_16px_16px_16px] border border-[#ded8cc] bg-[#fffdf8] p-3 text-[#10213a] transition hover:border-[#10213a]"
    >
      <div className="flex items-center gap-2">
        <img src="/tactics/favicon.svg" alt="" width={20} height={20} loading="lazy" className="h-5 w-5" />
        <p className="font-mono text-[9px] font-bold tracking-[.14em] text-[#64748b]">TACTICS / 今日の用語</p>
      </div>
      <p className="mt-2 font-display text-lg font-bold leading-tight">
        {term.term}
        <span className="ml-2 font-sans text-[11px] font-normal text-[#64748b]">{term.reading}</span>
      </p>
      <p className="mt-1 text-xs leading-relaxed text-[#334155]">{term.short}</p>
      <p className="mt-2 inline-flex items-center gap-0.5 text-[11px] font-bold text-[#a84420]">
        動く作戦盤で戦術を見る
        <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
      </p>
    </a>
  );
}
