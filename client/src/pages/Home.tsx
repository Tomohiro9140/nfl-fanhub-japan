/**
 * MY TEAM（/my-team）: 応援チームのページ。サイトのホーム（/）は HomeHub.tsx。
 * Gameday Field Notes: mobile-first NFL viewing notebook.
 * Stable team metadata stays local; game, roster, injury and news data arrive from official caches.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  CircleAlert,
  Eye,
  EyeOff,
  Flag,
  Flame,
  Menu,
  ShieldCheck,
  X,
  Home as HomeIcon,
  Database,
  Trophy,
  GitFork,
  Activity,
  Globe,
  ChevronRight,
  ExternalLink,
  BookOpen,
} from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { favoriteTeamStorageKey, getTeamByCode, nflTeams, watchedTicketStorageKey, type FavoriteTeam, type TeamBrand } from "@/lib/nflTeams";
import { OfficialTeamFeed } from "@/components/OfficialTeamFeed";
import { OfficialGameTicket, OfficialRosterMoveDigest, OfficialStatusRadar, type TeamSnapshot } from "@/components/OfficialGameExperience";
import { OfficialLatestResults, OfficialLeagueDashboard, type LeagueDashboard } from "@/components/OfficialLeagueDashboard";
import { ExciteIndexDialog } from "@/components/ExciteIndexDialog";
import { preloadAtlasRoute, preloadCoachingTreeRoute, preloadFieldlineRoute } from "@/lib/routePreload";
import { spoilerModeForTeamChange } from "@/lib/teamExperience";
import { trpc } from "@/lib/trpc";
import { nflSeasonFor } from "@shared/season";

const brandLogo = "/fan-hub-field-mark.png";
const GameStatsDialog = React.lazy(async () => {
  const module = await import("@/components/GameStatsDialog");
  return { default: module.GameStatsDialog };
});

/** Defers below-the-fold data until the section is close enough to enter view. */
function useNearViewport(element: HTMLElement | null, rootMargin = "520px") {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!element || ready) return;
    if (!("IntersectionObserver" in window)) {
      setReady(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      setReady(true);
      observer.disconnect();
    }, { rootMargin });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, ready, rootMargin]);
  return ready;
}

/** Starts a non-critical request after the first paint has had an idle opportunity. */
function useIdlePreload(timeout = 650) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const idleWindow = window as Window & typeof globalThis & {
      requestIdleCallback?: (callback: IdleRequestCallback, options?: IdleRequestOptions) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    const markReady = () => setReady(true);
    const idleHandle = idleWindow.requestIdleCallback?.(markReady, { timeout });
    const timerHandle = idleHandle === undefined ? window.setTimeout(markReady, timeout) : undefined;
    return () => {
      if (idleHandle !== undefined) idleWindow.cancelIdleCallback?.(idleHandle);
      if (timerHandle !== undefined) window.clearTimeout(timerHandle);
    };
  }, [timeout]);
  return ready;
}

function TeamMark({ team, short, brand }: { team: string; short: string; brand: TeamBrand }) {
  return (
    <div
      className="relative grid h-10 w-10 place-items-center rounded-[12px] border-2 font-display text-base font-black tracking-tight shadow-[0_2px_0_rgba(16,33,58,0.10)]"
      style={{ backgroundColor: brand.primary, borderColor: brand.accent, color: brand.onPrimary }}
      aria-label={team}
    >
      {short}
    </div>
  );
}

export function SpoilerSwitch({
  spoilerMode,
  onToggle,
  onOpenExciteIndex,
}: {
  spoilerMode: boolean;
  onToggle: () => void;
  onOpenExciteIndex?: () => void;
}) {
  const panelClass = [
    "memo-slip relative overflow-hidden border p-4 transition-colors",
    spoilerMode ? "border-[#b8dca8] bg-[#f0f8eb]" : "border-[#ded8cc] bg-[#fffdf8]",
  ].join(" ");
  const iconClass = [
    "grid h-10 w-10 place-items-center rounded-xl",
    spoilerMode ? "bg-[#3d6b2c] text-white" : "bg-[#e9e3d6] text-[#526173]",
  ].join(" ");
  const toggleClass = [
    "relative h-7 w-12 rounded-full p-1 transition",
    spoilerMode ? "bg-[#3d6b2c]" : "bg-[#cbd5e1]",
  ].join(" ");
  const knobClass = [
    "block h-5 w-5 rounded-full bg-white shadow-sm transition-transform",
    spoilerMode ? "translate-x-5" : "translate-x-0",
  ].join(" ");

  return (
    <section id="safe" data-layout-scope="spoiler" className={panelClass}>
      <div className="flex items-center gap-3">
        <div className={iconClass}>{spoilerMode ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}</div>
        <p className="min-w-0 flex-1 font-display text-base font-bold leading-none tracking-wide">ネタバレ防止</p>
        {onOpenExciteIndex && (
          <button
            type="button"
            onClick={onOpenExciteIndex}
            className="inline-flex items-center gap-1 rounded-lg bg-[#e85d2a] px-3 py-1.5 font-mono text-[11px] font-black tracking-wider text-white shadow-sm hover:bg-[#c44719] transition"
          >
            <Flame className="h-3.5 w-3.5 fill-current" />
            注目ゲーム
          </button>
        )}
        <button onClick={onToggle} className={toggleClass} aria-pressed={spoilerMode} aria-label="ネタバレ防止モードを切り替える">
          <span className={knobClass} />
        </button>
      </div>
    </section>
  );
}

export default function Home() {
  const homeUtils = trpc.useUtils();
  const [spoilerMode, setSpoilerMode] = useState(true);
  const [navOpen, setNavOpen] = useState(false);
  // ホームの「応援するチームを選ぶ」から来たときは、チーム選択を開いた状態で始める
  const [teamDialogOpen, setTeamDialogOpen] = useState(
    () => typeof window !== "undefined" && new URLSearchParams(window.location.search).has("pick")
  );
  const [gameStatsUrl, setGameStatsUrl] = useState<string | null>(null);
  const [exciteDialogOpen, setExciteDialogOpen] = useState(false);
  const [pickerConference, setPickerConference] = useState<"AFC" | "NFC">("AFC");
  const [forceLastGame, setForceLastGame] = useState(false);
  const [statusSection, setStatusSection] = useState<HTMLElement | null>(null);
  const [leagueSection, setLeagueSection] = useState<HTMLElement | null>(null);

  const statusSectionRef = useCallback((element: HTMLElement | null) => setStatusSection(element), []);
  const leagueSectionRef = useCallback((element: HTMLElement | null) => setLeagueSection(element), []);

  const debugTeamCode =
    typeof window !== "undefined" && import.meta.env.DEV
      ? new URLSearchParams(window.location.search).get("teamDebug")
      : null;

  const [favorite, setFavorite] = useState<FavoriteTeam>(() => {
    if (typeof window === "undefined") return nflTeams[0];
    return getTeamByCode(debugTeamCode) ?? getTeamByCode(window.localStorage.getItem(favoriteTeamStorageKey)) ?? nflTeams[0];
  });

  const [watchedTicketUrl, setWatchedTicketUrl] = useState<string | null>(() => {
    if (typeof window === "undefined" || debugTeamCode) return null;
    return window.localStorage.getItem(`${watchedTicketStorageKey}:${favorite.code}`);
  });

  const snapshotInput = useMemo(
    () => ({
      teamCode: favorite.code,
      skipGameUrl: watchedTicketUrl ?? undefined,
      forceLastGame: forceLastGame || undefined,
      includeRoster: false,
    }),
    [favorite.code, watchedTicketUrl, forceLastGame]
  );
  const rosterSnapshotInput = useMemo(() => ({ ...snapshotInput, includeRoster: true }), [snapshotInput]);
  const leagueCalendarInput = useMemo(() => ({ teamCode: favorite.code }), [favorite.code]);
  const latestResultInput = useMemo(() => ({ teamCode: favorite.code }), [favorite.code]);

  const shouldLoadStatus = useNearViewport(statusSection, "160px");
  const shouldWarmLeagueSummary = useIdlePreload();
  const shouldLoadLeagueCalendar = useNearViewport(leagueSection, "900px");
  const shouldLoadLeagueSummary = shouldWarmLeagueSummary || shouldLoadLeagueCalendar;
  const shouldWarmGameStatsData = useIdlePreload(1_250);

  const snapshotQuery = trpc.teamSnapshot.byTeam.useQuery(snapshotInput, {
    refetchInterval: 60 * 1000,
    staleTime: 45 * 1000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    retry: 1,
  });
  const rosterSnapshotQuery = trpc.teamSnapshot.byTeam.useQuery(rosterSnapshotInput, {
    enabled: shouldLoadStatus,
    refetchInterval: 5 * 60 * 1000,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: 1,
  });
  const latestResultQuery = trpc.leagueDashboard.latestResult.useQuery(latestResultInput, {
    refetchInterval: 60 * 1000,
    staleTime: 45 * 1000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    retry: 1,
  });
  const leagueQuery = trpc.leagueDashboard.summary.useQuery(undefined, {
    enabled: shouldLoadLeagueSummary,
    refetchInterval: 60 * 1000,
    staleTime: 45 * 1000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    retry: 1,
  });
  const leagueCalendarQuery = trpc.leagueDashboard.calendar.useQuery(leagueCalendarInput, {
    enabled: shouldLoadLeagueCalendar,
    refetchInterval: 15 * 60 * 1000,
    staleTime: 15 * 60 * 1000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: 1,
  });

  const gameStatsWarmUrl = useMemo(() => {
    if (spoilerMode) return null;
    return (
      latestResultQuery.data?.results.find((game) => game.gameState === "FINAL" && game.gameUrl.includes("/games/"))
        ?.gameUrl ?? null
    );
  }, [latestResultQuery.data, spoilerMode]);

  const snapshot = (rosterSnapshotQuery.data ?? snapshotQuery.data) as TeamSnapshot | undefined;
  const leagueDashboard = useMemo(
    () =>
      leagueQuery.data
        ? ({ ...leagueQuery.data, calendar: leagueCalendarQuery.data?.calendar ?? [] } as LeagueDashboard)
        : undefined,
    [leagueQuery.data, leagueCalendarQuery.data]
  );

  const forceScheduleEmpty =
    typeof window !== "undefined" &&
    import.meta.env.DEV &&
    new URLSearchParams(window.location.search).get("scheduleFallbackTest") === "empty";
  const displaySnapshot = forceScheduleEmpty && snapshot ? { ...snapshot, nextGame: undefined } : snapshot;

  /** 自チームの直近完了試合（ネタバレ足切り基準用） */
  const latestCompletedGameForResult = useMemo(() => {
    const results = latestResultQuery.data?.results ?? [];
    return results.find(
      (game) =>
        (game.awayTeamCode === favorite.code || game.homeTeamCode === favorite.code) &&
        /final|completed/i.test(game.gameState ?? "")
    );
  }, [latestResultQuery.data, favorite.code]);

  /** ニュースフィードに渡す対象試合 */
  const activeFeedGame = useMemo(() => {
    if (forceLastGame || displaySnapshot?.canRestoreLastGame) {
      return latestCompletedGameForResult ?? displaySnapshot?.gameDayStatus ?? displaySnapshot?.nextGame;
    }
    return displaySnapshot?.gameDayStatus ?? displaySnapshot?.nextGame ?? undefined;
  }, [forceLastGame, displaySnapshot?.canRestoreLastGame, displaySnapshot?.gameDayStatus, displaySnapshot?.nextGame, latestCompletedGameForResult]);

  const divisionGroups = useMemo(
    () =>
      ["East", "North", "South", "West"].map((division) => ({
        division,
        teams: nflTeams.filter((team) => team.conference === pickerConference && team.division === division),
      })),
    [pickerConference]
  );

  // 再読み込みでチーム選択がまた開かないように、?pick を住所から外す
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("pick")) return;
    url.searchParams.delete("pick");
    window.history.replaceState(window.history.state, "", url);
  }, []);

  useEffect(() => {
    if (debugTeamCode) {
      setWatchedTicketUrl(null);
      setForceLastGame(false);
      return;
    }
    setWatchedTicketUrl(window.localStorage.getItem(`${watchedTicketStorageKey}:${favorite.code}`));
    setForceLastGame(false);
  }, [debugTeamCode, favorite.code]);

  /** 週を跨いだ古いスキップ情報が残っていた場合に自動破棄する安全策 */
  useEffect(() => {
    if (!latestCompletedGameForResult || !watchedTicketUrl || typeof window === "undefined") return;
    const currentMatchKey = `${latestCompletedGameForResult.gameDate ?? ""}_${new Date(latestCompletedGameForResult.kickoffAt ?? 0).getTime()}`;
    const savedMatchKey = window.localStorage.getItem(`${watchedTicketStorageKey}:${favorite.code}:matchKey`);
    if (savedMatchKey && savedMatchKey !== currentMatchKey) {
      window.localStorage.removeItem(`${watchedTicketStorageKey}:${favorite.code}`);
      window.localStorage.removeItem(`${watchedTicketStorageKey}:${favorite.code}:matchKey`);
      setWatchedTicketUrl(null);
      setForceLastGame(false);
    }
  }, [latestCompletedGameForResult, watchedTicketUrl, favorite.code]);

  useEffect(() => {
    if (forceLastGame && snapshot && !snapshot.canRestoreLastGame) setForceLastGame(false);
  }, [forceLastGame, snapshot]);

  useEffect(() => {
    if (!shouldWarmGameStatsData || !gameStatsWarmUrl) return;
    const timer = window.setTimeout(() => {
      void homeUtils.gameStats.byGameUrl.prefetch({ gameUrl: gameStatsWarmUrl });
    }, 160);
    return () => window.clearTimeout(timer);
  }, [gameStatsWarmUrl, homeUtils, shouldWarmGameStatsData]);

  const toggleSpoiler = () => {
    setSpoilerMode((current) => {
      const next = !current;
      if (!next) void import("@/components/GameStatsDialog");
      return next;
    });
  };

  const chooseFavorite = (team: FavoriteTeam) => {
    setSpoilerMode((current) => spoilerModeForTeamChange(favorite.code, team.code, current));
    if (!debugTeamCode) window.localStorage.setItem(favoriteTeamStorageKey, team.code);
    setFavorite(team);
    setTeamDialogOpen(false);
  };

  const warmAtlasRoute = () => {
    void preloadAtlasRoute();
  };
  const warmCoachingTreeRoute = () => {
    void preloadCoachingTreeRoute();
  };
  const warmFieldlineRoute = () => {
    void preloadFieldlineRoute();
  };
  const warmGameStats = (gameSourceUrl: string) => {
    void homeUtils.gameStats.byGameUrl.prefetch({ gameUrl: gameSourceUrl });
  };

  const markTicketWatched = (gameSourceUrl: string) => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(`${watchedTicketStorageKey}:${favorite.code}`, gameSourceUrl);
      if (latestCompletedGameForResult) {
        const currentMatchKey = `${latestCompletedGameForResult.gameDate ?? ""}_${new Date(latestCompletedGameForResult.kickoffAt ?? 0).getTime()}`;
        window.localStorage.setItem(`${watchedTicketStorageKey}:${favorite.code}:matchKey`, currentMatchKey);
      }
    }
    setWatchedTicketUrl(gameSourceUrl);
    setForceLastGame(false);
  };

  const restoreLastGame = () => {
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(`${watchedTicketStorageKey}:${favorite.code}`);
      window.localStorage.removeItem(`${watchedTicketStorageKey}:${favorite.code}:matchKey`);
    }
    setWatchedTicketUrl(null);
    setForceLastGame(true);
  };

  // メインナビゲーション項目定義（SIMULATOR / シード順＆ドラフト予想 に更新）
  const navItems = useMemo(
    () => [
      { id: "HOME", label: "HOME", href: "/", icon: HomeIcon, desc: "トップ" },
      { id: "MY TEAM", label: "MY TEAM", href: "/my-team", icon: Flag, desc: "ニュース・試合・日程", current: true },
      { id: "FIELDLINE", label: "FIELDLINE", href: "/fieldline/", icon: Activity, desc: "戦術・ドライブ分析", preload: warmFieldlineRoute },
      { id: "COACHING TREE", label: "COACHING TREE", href: "/coaching-tree/", icon: GitFork, desc: "コーチ相関ツリー", preload: warmCoachingTreeRoute },
      { id: "ATLAS", label: "ATLAS", href: "/atlas/", icon: Database, desc: "選手名鑑・契約", preload: warmAtlasRoute },
      { id: "SIMULATOR", label: "SEASON SIMULATOR", href: "/playoffs/", icon: Trophy, desc: "シード順＆ドラフト予想" },
      { id: "TACTICS", label: "TACTICS", href: "/tactics/", icon: BookOpen, desc: "ルールと戦術の動く図解" },
      { id: "LINKS", label: "LINKS", href: "/links", icon: Globe, desc: "ブログ・メディア" },
      { id: "WAR ROOM", label: "WAR ROOM", href: "https://nfl-warroom-japan.onrender.com/", icon: ExternalLink, desc: "GMシミュレーター" },
      { id: "CARD COMPS", label: "CARD COMPS", href: "https://gridironcomps.cloud.run/", icon: ExternalLink, desc: "NFLカードの相場" },
    ],
    []
  );

  return (
    <div className="min-h-screen overflow-x-clip bg-[#f5f2ea] text-[#10213a] selection:bg-[#e85d2a] selection:text-white">
      <div className="field-grid pointer-events-none fixed inset-0 z-0 opacity-[.16]" />

      {/* ヘッダー */}
      <header className="sticky top-0 z-30 border-b border-[#ded8cc]/80 bg-[#f5f2ea]/92 backdrop-blur-lg">
        <div className="mx-auto flex h-[68px] w-full min-w-0 max-w-6xl items-center justify-between px-4 sm:px-6">
          <a href="/" className="flex items-center gap-2.5" aria-label="NFL Fan Hub Japan ホーム">
            <img src={brandLogo} alt="FAN/HUBのフィールドノートロゴ" className="h-9 w-9 object-contain" />
            <span className="font-display text-xl font-extrabold tracking-[-.03em]">
              FAN<span className="text-[#e85d2a]">/</span>HUB
            </span>
          </a>

          {/* デスクトップナビゲーション */}
          <nav className="hidden items-center gap-1 md:flex" aria-label="主要ナビゲーション">
            <a href="/my-team" aria-current="page" className="nav-link font-bold text-[#e85d2a]">
              MY TEAM
            </a>
            <a
              href="/fieldline/"
              onPointerEnter={warmFieldlineRoute}
              onPointerDown={warmFieldlineRoute}
              onFocus={warmFieldlineRoute}
              className="nav-link"
            >
              FIELDLINE
            </a>
            <a
              href="/coaching-tree/"
              onPointerEnter={warmCoachingTreeRoute}
              onPointerDown={warmCoachingTreeRoute}
              onFocus={warmCoachingTreeRoute}
              className="nav-link"
            >
              COACHING TREE
            </a>
            <a
              href="/atlas/"
              onPointerEnter={warmAtlasRoute}
              onPointerDown={warmAtlasRoute}
              onFocus={warmAtlasRoute}
              className="nav-link"
            >
              ATLAS
            </a>
            <a href="/playoffs/" className="nav-link">
              SEASON SIMULATOR
            </a>
            <a href="/tactics/" className="nav-link hidden lg:inline">
              TACTICS
            </a>
            <a href="/links" className="nav-link">
              LINKS
            </a>
          </nav>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setTeamDialogOpen(true)}
              className="inline-flex items-center gap-2 border border-[#d7d1c4] bg-white px-2.5 py-2 text-[11px] font-bold transition hover:border-[#10213a]"
            >
              <Flag className="h-3.5 w-3.5 text-[#e85d2a]" /> TEAM / {favorite.code}
            </button>

            {/* 三本線メニューボタン */}
            <button
              onClick={() => setNavOpen(true)}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#d7d1c4] bg-white text-[#10213a] shadow-sm transition hover:border-[#10213a] hover:bg-[#fffaf0] active:scale-95"
              aria-label="メニューを開く"
            >
              <Menu className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      {/* スライドイン ナビゲーションメニュー（画面の半分: w-1/2） */}
      {navOpen && (
        <div className="fixed inset-0 z-50 flex justify-end">
          {/* 背景オーバーレイ */}
          <div
            className="fixed inset-0 bg-black/40 backdrop-blur-sm transition-opacity"
            onClick={() => setNavOpen(false)}
          />

          {/* ドロワーメニュー本体（画面幅の50%） */}
          <div className="relative z-10 flex h-full w-1/2 flex-col border-l border-[#ded8cc] bg-[#fcfaf5] p-3 shadow-2xl sm:p-4">
            <div className="flex items-center justify-between border-b border-[#ded8cc] pb-2.5">
              <span className="font-mono text-[10px] font-bold tracking-widest text-[#64748b]">
                MENU
              </span>
              <button
                type="button"
                onClick={() => setNavOpen(false)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[#ded8cc] bg-white text-[#10213a] hover:bg-[#fffaf0]"
                aria-label="メニューを閉じる"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <nav className="mt-3 flex-1 space-y-1 overflow-y-auto">
              {navItems.map((item) => {
                const Icon = item.icon;
                return (
                  <a
                    key={item.href}
                    href={item.href}
                    target={item.href.startsWith("https://") ? "_blank" : undefined}
                    rel={item.href.startsWith("https://") ? "noopener noreferrer" : undefined}
                    onClick={() => setNavOpen(false)}
                    onPointerEnter={item.preload}
                    onPointerDown={item.preload}
                    onFocus={item.preload}
                    className={`group flex items-center justify-between rounded-lg border px-2 py-2 transition ${
                      item.current
                        ? "border-[#10213a] bg-[#10213a] text-white shadow-sm"
                        : "border-transparent bg-transparent text-[#10213a] hover:border-[#ded8cc] hover:bg-white"
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0 pr-1 flex-1">
                      <div
                        className={`grid h-6 w-6 shrink-0 place-items-center rounded-md ${
                          item.current ? "bg-[#e85d2a] text-white" : "bg-[#ded8cc]/50 text-[#10213a]"
                        }`}
                      >
                        <Icon className="h-3 w-3" />
                      </div>
                      <div className="min-w-0">
                        <p className="font-display text-[11px] font-bold leading-tight truncate">{item.label}</p>
                        <p
                          className={`font-mono text-[8.5px] truncate ${
                            item.current ? "text-slate-300" : "text-[#64748b]"
                          }`}
                        >
                          {item.desc}
                        </p>
                      </div>
                    </div>
                    <ChevronRight
                      className={`h-3 w-3 shrink-0 transition group-hover:translate-x-0.5 ${
                        item.current ? "text-[#e85d2a]" : "text-[#94a3b8]"
                      }`}
                    />
                  </a>
                );
              })}
            </nav>

            <div className="border-t border-[#ded8cc] pt-2.5 text-center">
              <p className="font-mono text-[8.5px] text-[#94a3b8]">
                NFL FAN HUB © 2026
              </p>
            </div>
          </div>
        </div>
      )}

      {/* 推しチーム選択モーダル */}
      <Dialog open={teamDialogOpen} onOpenChange={setTeamDialogOpen}>
        <DialogContent className="border-[#d7d1c4] bg-[#f5f2ea] p-5 sm:max-w-md" showCloseButton>
          <DialogHeader className="text-left">
            <p className="font-mono text-[10px] font-bold tracking-[.16em] text-[#64748b]">YOUR HUDDLE</p>
            <DialogTitle className="font-display text-2xl font-extrabold tracking-[.08em]">FAVORITE TEAM</DialogTitle>
            <DialogDescription className="text-[12px]">
              AFC／NFCと地区から推しチームを選択します。選択状態はこの端末に保存されます。
            </DialogDescription>
          </DialogHeader>
          <div className="flex gap-2 border-b border-[#d7d1c4] pb-3">
            <button
              onClick={() => setPickerConference("AFC")}
              className={`px-3 py-1.5 font-mono text-xs font-bold tracking-[.12em] ${
                pickerConference === "AFC" ? "bg-[#10213a] text-white" : "border border-[#d7d1c4] bg-white text-[#526173]"
              }`}
            >
              AFC
            </button>
            <button
              onClick={() => setPickerConference("NFC")}
              className={`px-3 py-1.5 font-mono text-xs font-bold tracking-[.12em] ${
                pickerConference === "NFC" ? "bg-[#10213a] text-white" : "border border-[#d7d1c4] bg-white text-[#526173]"
              }`}
            >
              NFC
            </button>
          </div>
          <div className="max-h-[52vh] space-y-4 overflow-y-auto pr-1">
            {divisionGroups.map(({ division, teams }) => (
              <section key={division}>
                <p className="mb-2 font-mono text-[10px] font-bold tracking-[.16em] text-[#64748b]">
                  {pickerConference} {division.toUpperCase()}
                </p>
                <div className="grid grid-cols-2 gap-2">
                  {teams.map((team) => (
                    <button
                      key={team.code}
                      onClick={() => chooseFavorite(team)}
                      className={`flex items-center gap-2 border p-2.5 text-left transition hover:border-[#e85d2a] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#10213a] ${
                        favorite.code === team.code ? "border-[#e85d2a] bg-[#fffaf0]" : "border-[#d7d1c4] bg-white"
                      }`}
                    >
                      <TeamMark team={team.name} short={team.code} brand={team.brand} />
                      <span className="min-w-0 flex-1">
                        <span className="block font-display text-base font-bold tracking-wide">{team.code}</span>
                        <span className="block truncate text-[10px] text-[#64748b]">{team.name}</span>
                      </span>
                      {favorite.code === team.code && <ShieldCheck className="h-3.5 w-3.5 text-[#e85d2a]" />}
                    </button>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <main className="relative z-10 mx-auto w-full min-w-0 max-w-6xl overflow-x-clip px-4 pb-24 pt-4 sm:px-6 sm:pt-6">
        {snapshotQuery.isError && (
          <div className="mb-3 flex items-center gap-2 border border-[#f1c7b5] bg-[#fff4ef] px-3 py-2 text-[11px] text-[#a34220]">
            <CircleAlert className="h-4 w-4" />
            公式データを一時的に取得できません。保存済みの情報を再試行します。
          </div>
        )}
        <div className="min-w-0 space-y-3">
          <OfficialGameTicket
            favorite={favorite}
            snapshot={displaySnapshot}
            loading={snapshotQuery.isLoading}
            spoilerMode={spoilerMode}
            hasWatchedTicket={Boolean(watchedTicketUrl)}
            canRestoreLastGame={Boolean(displaySnapshot?.canRestoreLastGame)}
            onMarkWatched={markTicketWatched}
            onRestoreLastGame={restoreLastGame}
            onOpenGameStats={setGameStatsUrl}
          />
          <SpoilerSwitch
            spoilerMode={spoilerMode}
            onToggle={toggleSpoiler}
            onOpenExciteIndex={() => setExciteDialogOpen(true)}
          />
          <OfficialLatestResults
            favorite={favorite}
            dashboard={latestResultQuery.data}
            loading={latestResultQuery.isLoading}
            spoilerMode={spoilerMode}
            onOpenGameStats={setGameStatsUrl}
            onWarmGameStats={warmGameStats}
          />
          <div data-layout-scope="official-feed" className="min-w-0">
            <OfficialTeamFeed
              favorite={favorite}
              spoilerMode={spoilerMode}
              completedGame={activeFeedGame}
            />
          </div>
          <div ref={statusSectionRef}>
            <OfficialStatusRadar
              favorite={favorite}
              snapshot={displaySnapshot}
              loading={snapshotQuery.isLoading || (shouldLoadStatus && rosterSnapshotQuery.isLoading)}
            />
            <OfficialRosterMoveDigest snapshot={displaySnapshot} loading={snapshotQuery.isLoading} />
          </div>
        </div>
        <div ref={leagueSectionRef} className="mt-3">
          <OfficialLeagueDashboard
            favorite={favorite}
            dashboard={leagueDashboard}
            loading={!shouldLoadLeagueSummary || leagueQuery.isLoading}
            calendarLoading={!shouldLoadLeagueCalendar || leagueCalendarQuery.isLoading}
            spoilerMode={spoilerMode}
          />
        </div>
      </main>

      {gameStatsUrl ? (
        <React.Suspense fallback={null}>
          <GameStatsDialog
            gameUrl={gameStatsUrl}
            onOpenChange={(open) => {
              if (!open) setGameStatsUrl(null);
            }}
          />
        </React.Suspense>
      ) : null}
      <ExciteIndexDialog open={exciteDialogOpen} onClose={() => setExciteDialogOpen(false)} season={nflSeasonFor()} />
    </div>
  );
}
