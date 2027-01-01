/**
 * サイトのホーム（/）。各機能への入口を、スマホでもスクロールなしで見せる。
 * 応援チームのニュースや試合は MY TEAM（/my-team、Home.tsx）にある。
 * ここにはスコアや勝敗を出さない（ネタバレ防止の切替を置いていないため）。
 */
import { useState, type ReactNode } from "react";
import { Link } from "wouter";
import { EmbeddedAppNav } from "@/components/EmbeddedAppNav";
import type { TeamSnapshot } from "@/components/OfficialGameExperience";
import { fieldlineTeamBrand } from "@/lib/fieldlineTeams";
import { nextGameLine } from "@/lib/nextGameLine";
import { favoriteTeamStorageKey, getTeamByCode, teamNickname, watchedTicketStorageKey } from "@/lib/nflTeams";
import { preloadAtlasRoute, preloadCoachingTreeRoute, preloadFieldlineRoute, preloadMyTeamRoute } from "@/lib/routePreload";
import { trpc } from "@/lib/trpc";

const INK = "#10213a";
const NAVY = "#0e2240";
const SAND = "#ebe5d8";
const PAPER = "#fffdf8";
const ORANGE = "#e85d2a";

const cardClass = "border border-[#ded8cc] bg-[#fffdf8] transition hover:border-[#10213a]";

function Art({ background = SAND, children }: { background?: string; children: ReactNode }) {
  return (
    <svg viewBox="0 0 72 72" aria-hidden="true" className="h-[58px] w-[58px] shrink-0 lg:h-20 lg:w-20">
      <rect width="72" height="72" rx="10" fill={background} />
      {children}
    </svg>
  );
}

const simulatorArt = (
  <Art>
    <g fill={PAPER} stroke={INK} strokeWidth="2">
      <rect x="10" y="12" width="36" height="13" rx="3" />
      <rect x="10" y="47" width="36" height="13" rx="3" />
    </g>
    <rect x="10" y="29.5" width="36" height="13" rx="3" fill={ORANGE} />
    <path d="M56 58V16M50 22L56 15L62 22" fill="none" stroke={INK} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
  </Art>
);

const coachingTreeArt = (
  <Art>
    <path d="M36 18V36M14 54V36H58V54M36 36V54" fill="none" stroke={INK} strokeWidth="2" />
    <circle cx="36" cy="16" r="8" fill={INK} />
    <g fill={PAPER} stroke={INK} strokeWidth="2">
      <circle cx="14" cy="55" r="6.5" />
      <circle cx="36" cy="55" r="6.5" />
      <circle cx="58" cy="55" r="6.5" />
    </g>
  </Art>
);

const fieldlineArt = (
  <Art>
    <path d="M36 12V60" stroke={INK} strokeWidth="1.5" />
    <g fill={INK}>
      <rect x="12" y="16" width="22" height="9" rx="2" />
      <rect x="20" y="31.5" width="14" height="9" rx="2" />
      <rect x="9" y="47" width="25" height="9" rx="2" />
    </g>
    <g fill="#1f6fa8">
      <rect x="38" y="16" width="15" height="9" rx="2" />
      <rect x="38" y="31.5" width="24" height="9" rx="2" />
      <rect x="38" y="47" width="18" height="9" rx="2" />
    </g>
  </Art>
);

const atlasArt = (
  <Art>
    <circle cx="32" cy="32" r="17" fill={PAPER} stroke={INK} strokeWidth="3" />
    <path d="M45 45L59 59" stroke={INK} strokeWidth="5" strokeLinecap="round" />
    <circle cx="32" cy="27" r="5" fill={INK} />
    <path d="M22 41a10 9 0 0 1 20 0" fill={INK} />
  </Art>
);

const warRoomArt = (
  <Art background={NAVY}>
    {Array.from({ length: 23 }, (_, index) => (
      <rect
        key={index}
        x={9 + (index % 5) * 11.5}
        y={11 + Math.floor(index / 5) * 11}
        width="8.5"
        height="7.5"
        rx="1.5"
        fill={[3, 11, 19].includes(index) ? ORANGE : "#6f86a4"}
      />
    ))}
  </Art>
);

const cardCompsArt = (
  <Art>
    <rect x="12" y="16" width="26" height="38" rx="3" fill={NAVY} transform="rotate(-10 25 35)" />
    <rect x="24" y="14" width="28" height="42" rx="3" fill={PAPER} stroke={INK} strokeWidth="2.5" />
    <circle cx="38" cy="27" r="5" fill={INK} />
    <path d="M29 40a9 8 0 0 1 18 0" fill={INK} />
    <path d="M29 49H47" stroke={ORANGE} strokeWidth="4" />
    <path d="M60 44V22M55 28L60 21L65 28" fill="none" stroke={INK} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
  </Art>
);

const linksArt = (
  <Art>
    <rect x="15" y="14" width="42" height="44" rx="4" fill={PAPER} stroke={INK} strokeWidth="2.5" />
    <path d="M22 24H50" stroke={INK} strokeWidth="5" />
    <path d="M22 35H50M22 42H50M22 49H40" stroke="#8a94a3" strokeWidth="2.5" />
  </Art>
);

const tiles: Array<{ name: string; note: string; href: string; art: ReactNode; preload?: () => unknown; wide?: boolean }> = [
  { name: "SIMULATOR", note: "勝敗を予想", href: "/playoffs", art: simulatorArt },
  { name: "COACHING TREE", note: "コーチの系譜", href: "/coaching-tree", art: coachingTreeArt, preload: preloadCoachingTreeRoute },
  { name: "FIELDLINE", note: "チーム比較", href: "/fieldline", art: fieldlineArt, preload: preloadFieldlineRoute },
  { name: "ATLAS", note: "選手名鑑", href: "/atlas", art: atlasArt, preload: preloadAtlasRoute },
  { name: "WAR ROOM", note: "GM体験 ↗", href: "https://nfl-warroom-japan.onrender.com/", art: warRoomArt },
  { name: "CARD COMPS", note: "カード相場 ↗", href: "https://gridironcomps.cloud.run/", art: cardCompsArt },
  { name: "LINKS", note: "ブログ・メディア", href: "/links", art: linksArt, wide: true },
];

function Tile({ name, note, href, art, preload, wide }: (typeof tiles)[number]) {
  // 7つなので、最後の1つを2つ分の幅にして端をそろえる
  const className = `${wide ? "col-span-2 " : ""}flex h-[72px] sm:h-20 items-center justify-between gap-1.5 rounded-[14px] pl-3 pr-2 lg:h-28 lg:pl-5 lg:pr-4 ${cardClass}`;
  const body = (
    <>
      <span className="min-w-0">
        <span className="block font-display text-lg font-extrabold leading-[1.15] lg:text-[25px]">{name}</span>
        <span className="mt-0.5 block text-[11px] leading-[1.45] text-[#3b4a5f] [word-break:auto-phrase] lg:text-[13px]">{note}</span>
      </span>
      {art}
    </>
  );
  if (href.startsWith("https://")) {
    return <a href={href} target="_blank" rel="noopener noreferrer" className={className}>{body}</a>;
  }
  return <Link href={href} className={className} onPointerEnter={preload} onPointerDown={preload} onFocus={preload}>{body}</Link>;
}

const receiverRoute = "M127 197V137Q125 114 45 91";
/** 走る選手：[走路, 走り終わる場所, 走り終わる時点(0〜1)] */
const runners: Array<[string, [number, number], number]> = [
  ["M62 197V159H43", [43, 159], 0.45],
  [receiverRoute, [45, 91], 0.75],
  ["M233 197V137Q235 114 315 91", [315, 91], 0.75],
  ["M298 197V159H317", [317, 159], 0.45],
];

/** TACTICS の動く作戦盤。端末で「動きを減らす」を選んでいる人には、動き終わりの絵を出す。 */
function PlayBoard() {
  const [still] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const motion = (path: string, keyPoints: string, keyTimes: string) => (
    <animateMotion dur="3.6s" repeatCount="indefinite" calcMode="linear" keyPoints={keyPoints} keyTimes={keyTimes} path={path} />
  );
  return (
    <svg viewBox="14 74 270 138" preserveAspectRatio="xMinYMid slice" aria-hidden="true" className="block h-full min-h-0 w-full" style={{ background: NAVY }}>
      <path d="M0 91H360M0 137H360M0 197H360" stroke="#fff" strokeOpacity=".13" />
      <path d="M0 174H360" stroke="#fff" strokeOpacity=".35" strokeDasharray="4 4" />
      <rect x="24" y="84" width="50" height="50" rx="3" fill="#57c79a" fillOpacity=".22" stroke="#57c79a" strokeDasharray="4 3" />
      {runners.map(([path]) => (
        <path key={path} d={path} fill="none" stroke="#80c3da" strokeWidth={path === receiverRoute ? 4 : 2} strokeOpacity={path === receiverRoute ? 1 : 0.5} strokeLinecap="round" />
      ))}
      <g fill="#e68677">
        {[[105, 90], [255, 90], [180, 148], [310, 146], [50, 146]].map(([cx, cy]) => <circle key={cx} cx={cx} cy={cy} r="8" />)}
      </g>
      <circle cx="50" cy="146" r="12.5" fill="none" stroke="#f2c14e" strokeWidth="2.5" />
      <g fill="#eff2f5">
        <circle cx="180" cy="198" r="8.5" />
        {runners.map(([path, [cx, cy], end]) =>
          still ? <circle key={path} cx={cx} cy={cy} r="8.5" /> : <circle key={path} r="8.5">{motion(path, "0;1;1", `0;${end};1`)}</circle>
        )}
      </g>
      <ellipse {...(still ? { cx: 45, cy: 91 } : {})} rx="5.5" ry="3.5" fill="#b5653a" stroke="#fff" strokeWidth=".8">
        {still ? null : motion("M186 194L45 91", "0;0;1;1", "0;.45;.75;1")}
      </ellipse>
    </svg>
  );
}

function MyTeamCard() {
  const [team] = useState(() => getTeamByCode(window.localStorage.getItem(favoriteTeamStorageKey)));
  const [skipGameUrl] = useState(() => (team && window.localStorage.getItem(`${watchedTicketStorageKey}:${team.code}`)) || undefined);
  // MY TEAM のページと同じ条件で読み、移動したときに読み直さないようにする
  const snapshotQuery = trpc.teamSnapshot.byTeam.useQuery(
    { teamCode: team?.code ?? "", skipGameUrl, forceLastGame: undefined, includeRoster: false },
    { enabled: Boolean(team), staleTime: 45 * 1000, retry: 1 }
  );
  const className =
    "flex min-h-[98px] items-center gap-[11px] rounded-2xl bg-[radial-gradient(circle_at_90%_0,#17496b_0,transparent_50%),linear-gradient(135deg,#0a1931,#112a4b)] px-3.5 py-3 text-white lg:h-[216px] lg:flex-wrap lg:content-center lg:gap-5 lg:p-6";
  const warm = { onPointerEnter: preloadMyTeamRoute, onPointerDown: preloadMyTeamRoute, onFocus: preloadMyTeamRoute };

  if (!team) {
    return (
      <Link href="/my-team?pick=1" className={className} {...warm}>
        <span className="min-w-0">
          <span className="block font-mono text-[10px] font-semibold tracking-[.12em] text-[#ffc1a7]">MY TEAM</span>
          <span className="block font-display text-2xl font-extrabold leading-tight lg:text-4xl">応援するチームを選ぶ</span>
          <span className="mt-0.5 block text-xs text-[#d5deea] lg:text-sm">ニュースと次の試合が届きます</span>
        </span>
        <span aria-hidden="true" className="ml-auto text-xl font-bold text-[#ffc1a7]">›</span>
      </Link>
    );
  }

  const line = snapshotQuery.isPending ? "読み込み中…" : snapshotQuery.data ? nextGameLine(snapshotQuery.data as TeamSnapshot) : "日程を取得できません";
  return (
    <Link href="/my-team" className={className} {...warm}>
      <img src={fieldlineTeamBrand[team.code]?.logo} alt="" className="h-[52px] w-[52px] shrink-0 rounded-full bg-white object-contain p-1.5 lg:h-[92px] lg:w-[92px] lg:p-2.5" />
      <span className="min-w-0">
        <span className="block font-mono text-[10px] font-semibold tracking-[.12em] text-[#ffc1a7]">MY TEAM</span>
        <span className="block font-display text-2xl font-extrabold uppercase leading-tight lg:text-[40px]">{teamNickname(team.code)}</span>
        <span className="mt-0.5 block text-xs text-[#d5deea] [word-break:auto-phrase] lg:text-sm">{line}</span>
      </span>
      <span className="ml-auto shrink-0 text-right text-[11.5px] font-bold leading-normal text-[#ffc1a7] lg:w-full lg:text-sm">
        ニュース<span className="hidden lg:inline">・</span><br className="lg:hidden" />日程 ›
      </span>
    </Link>
  );
}

export default function HomeHub() {
  return (
    <div className="min-h-screen bg-[#f5f2ea] text-[#10213a]">
      <header className="border-b border-[#ded8cc]">
        <div className="relative mx-auto flex h-[52px] max-w-6xl items-center px-3.5 sm:h-14 sm:px-6">
          <Link href="/" className="flex items-center gap-2" aria-label="NFL Fan Hub Japan ホーム">
            <img src="/fan-hub-field-mark.png" alt="" className="h-[30px] w-[30px] object-contain" />
            <span className="font-display text-xl font-extrabold tracking-[-.02em]">FAN<span className="text-[#e85d2a]">/</span>HUB</span>
          </Link>
          <EmbeddedAppNav current="HOME" />
        </div>
      </header>

      <main className="mx-auto grid max-w-6xl grid-cols-[minmax(0,1fr)] gap-2.5 px-3.5 py-2.5 sm:px-6 lg:grid-cols-[5fr_7fr] lg:gap-4 lg:py-[18px]">
        <h1 className="sr-only">NFL Fan Hub Japan</h1>
        <MyTeamCard />
        {/* TACTICS は別のアプリなので、画面内の切替ではなく通常のリンクで開く */}
        <a href="/tactics/" className={`grid h-[120px] grid-cols-[132px_minmax(0,1fr)] overflow-hidden rounded-2xl sm:h-[216px] sm:grid-cols-[minmax(0,1fr)_422px] lg:grid-cols-[210px_minmax(0,1fr)] ${cardClass}`}>
          <span className="self-center pl-3 pr-1.5 lg:px-6">
            <span className="mb-1.5 inline-block rounded-[5px] bg-[#3d6b2c] px-1.5 py-1 text-[10.5px] font-bold leading-none text-white lg:mb-2.5 lg:px-2 lg:py-1.5 lg:text-[13px]">初心者OK</span>
            <span className="block font-display text-2xl font-extrabold leading-[1.15] lg:text-[40px]">TACTICS</span>
            <span className="mt-1 block text-xs text-[#3b4a5f] lg:text-[15px]">ルールと戦術が、<br />動く図でわかる</span>
          </span>
          <PlayBoard />
        </a>
        <nav aria-label="機能一覧" className="grid grid-cols-2 gap-2 lg:col-span-2 lg:grid-cols-4 lg:gap-3.5">
          {tiles.map((tile) => <Tile key={tile.name} {...tile} />)}
        </nav>
      </main>
    </div>
  );
}
