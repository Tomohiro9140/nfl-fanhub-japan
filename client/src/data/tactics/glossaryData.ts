// 自動生成：Tactics（Tomohiro9140/nfl-play-tactics）の src/data/glossaryData.ts のコピー。直接直さず pnpm tactics:update で更新する。
import type { GlossaryTerm } from "./types";

/**
 * Tap-to-explain glossary. Terms stay in English (or the katakana used in the explanations);
 * `match` lists the exact spellings to link in running text, longest first wins.
 */
export const glossary: GlossaryTerm[] = [
  // Field and alignment (positions themselves are explained in the 基礎 tab)
  { id: "los", term: "LOS", reading: "Line of Scrimmage", match: ["LOS"], short: "ボールの位置を横に伸ばした線。攻撃と守備はこの線をはさんで向かい合い、スナップまでこの線を越えてはいけない。" },
  { id: "slot", term: "スロット", reading: "Slot", match: ["スロット"], short: "外側のWRとOLの間の位置。またはそこに並ぶレシーバー。" },

  // Coverages
  { id: "cover-0", term: "Cover 0", reading: "カバー0", match: ["Cover 0"], short: "深い位置にセーフティを置かず、全員がマンツーマンかブリッツに回る守備。" },
  { id: "cover-1", term: "Cover 1", reading: "カバー1", match: ["Cover 1"], short: "深いセーフティ1人を残し、他はマンツーマンで守る守備。" },
  { id: "cover-2", term: "Cover 2", reading: "カバー2", match: ["Cover 2"], short: "深いエリアを2人のセーフティが左右半分ずつ守るゾーン守備。" },
  { id: "cover-3", term: "Cover 3", reading: "カバー3", match: ["Cover 3"], short: "深いエリアをCB2人とセーフティ1人で3分割して守るゾーン守備。" },
  { id: "cover-4", term: "Cover 4", reading: "カバー4 / Quarters", match: ["Cover 4", "Quarters"], short: "深いエリアを4人で4分割して守る守備。レシーバーの動きに合わせてマンに近い対応もする。" },
  { id: "cover-6", term: "Cover 6", reading: "カバー6", match: ["Cover 6"], short: "フィールドの片側をCover 4、反対側をCover 2で守る組み合わせ。" },
  { id: "tampa-2", term: "Tampa 2", reading: "タンパ2", match: ["Tampa 2"], short: "Cover 2の中央の穴を、MLBが深く下がって埋める形。" },
  { id: "man", term: "マンツーマン", reading: "Man coverage", match: ["マンツーマン"], short: "守備の各選手が決まった相手を最後までマークする守り方。" },
  { id: "zone", term: "ゾーン守備", reading: "Zone coverage", match: ["ゾーン守備"], short: "各選手が決まったエリアを守り、そこに入ってきた相手に対応する守り方。" },
  { id: "pattern-match", term: "パターンマッチ", reading: "Pattern match", match: ["パターンマッチ"], short: "ゾーンで構え、ルートの組み合わせを見てマンのように相手を受け渡す守り方。" },
  { id: "meg", term: "MEG", reading: "Man Everywhere he Goes", match: ["MEG"], short: "担当レシーバーがどこへ動いても付いていく、完全なマンツーマンのルール。" },
  { id: "mod", term: "MOD", reading: "Man Only Deep", match: ["MOD"], short: "担当レシーバーが縦に深く走った時だけマンで付き、浅いルートは受け渡すルール。" },
  { id: "high", term: "1-High / 2-High", reading: "ワンハイ / ツーハイ", match: ["1-High", "2-High"], short: "スナップ前に深い位置にいるセーフティの人数。1人なら1-High、2人なら2-High。" },
  { id: "blitz", term: "ブリッツ", reading: "Blitz", match: ["ブリッツ", "Blitz"], short: "LBやDBも前に出て、通常より多い人数でQBに突っ込む守備の作戦。" },
  { id: "fire-zone", term: "Fire Zone", reading: "ファイアゾーン", match: ["Fire Zone"], short: "5人でブリッツしつつ、後ろは深い3人・浅い3人のゾーンで守る形。" },
  { id: "sim-pressure", term: "Simulated Pressure", reading: "シミュレイテッド・プレッシャー", match: ["Simulated Pressure"], short: "ラッシュは4人だけだが、普段と違う選手を突っ込ませてブリッツに見せる守備。" },
  { id: "disguise", term: "ディスガイズ", reading: "Disguise", match: ["ディスガイズ"], short: "スナップ前は別の守備に見せかけ、スナップ後に本当の形へ変える駆け引き。" },
  { id: "field-boundary", term: "Field / Boundary", reading: "フィールド / バウンダリー", match: ["Field", "Boundary"], short: "ボールの位置から見て、広い側がField、サイドラインが近い狭い側がBoundary。" },
  { id: "trips", term: "Trips", reading: "トリップス", match: ["Trips"], short: "片側に3人のレシーバーを並べる隊形。" },
  { id: "poach", term: "Poach", reading: "ポーチ", match: ["Poach"], short: "Tripsに対し、逆サイドのセーフティが中央を横切って3人目のレシーバーを見に来る守り方。" },
  { id: "passing-strength", term: "Passing Strength", reading: "パッシング・ストレングス", match: ["Passing Strength"], short: "レシーバーが多く並んでいる側。守備はこちらを基準に人を寄せる。" },

  // Routes
  { id: "go", term: "Go", reading: "ゴー", match: ["Go"], short: "まっすぐ縦に全力で走るルート。" },
  { id: "slant", term: "Slant", reading: "スラント", match: ["Slant"], short: "数歩前に出てから、内側へ斜めに切り込むルート。" },
  { id: "seam", term: "シーム", reading: "Seam", match: ["シーム", "Seam"], short: "ゾーンとゾーンの境目。またはそこを縦に割って走るルート。" },
  { id: "flat", term: "フラット", reading: "Flat", match: ["フラット", "Flat"], short: "スクリメージラインのすぐ先、サイドライン寄りの浅いエリア。またはそこへ出るルート。" },
  { id: "hitch", term: "Hitch", reading: "ヒッチ", match: ["Hitch", "ヒッチ"], short: "数ヤード走って振り返り、止まってパスを受けるルート。" },
  { id: "corner", term: "Corner", reading: "コーナー（ルート）", match: ["Corner"], short: "縦に走ってから、サイドライン方向の奥へ斜めに切るルート。" },
  { id: "screen", term: "スクリーン", reading: "Screen", match: ["スクリーン", "Screen"], short: "ブロッカーの壁の後ろで、近くの選手に短いパスを投げて走らせる作戦。" },
  { id: "dig", term: "Dig", reading: "ディグ", match: ["Dig"], short: "10〜15ヤード走ってから、内側へ直角に切るルート。" },
  { id: "post", term: "Post", reading: "ポスト", match: ["Post"], short: "縦に走ってから、ゴールポスト方向（内側の奥）へ切るルート。" },
  { id: "curl", term: "Curl", reading: "カール", match: ["Curl"], short: "縦に走ってから、QB側へ戻るように止まるルート。" },
  { id: "wheel", term: "Wheel", reading: "ホイール", match: ["Wheel"], short: "外へ出てから縦に駆け上がる、車輪のような軌道のルート。" },
  { id: "drag", term: "Drag", reading: "ドラッグ / シャロー", match: ["Drag", "Shallow"], short: "浅い位置でフィールドを横切るルート。" },
  { id: "checkdown", term: "Checkdown", reading: "チェックダウン", match: ["Checkdown"], short: "本命のルートが空いていない時に投げる、近くの安全な受け手（多くはRB）。" },

  // Concepts and techniques
  { id: "rpo", term: "RPO", reading: "Run-Pass Option", match: ["RPO"], short: "スナップ後に守備の反応を見て、ランかパスかをQBがその場で選ぶプレー。" },
  { id: "play-action", term: "プレイアクション", reading: "Play Action", match: ["プレイアクション"], short: "ランのふりをして守備を引きつけてから、パスを投げる作戦。" },
  { id: "hot", term: "Hot", reading: "ホット", match: ["Hot"], short: "ブリッツで守りきれない人数が来た時、空いた場所へすぐ投げる約束事。" },
  { id: "sight", term: "Sight Adjustment", reading: "サイト・アジャストメント", match: ["Sight Adjustment"], short: "レシーバーがブリッツを見て、その場でルートを短く変える約束事。" },
  { id: "leverage", term: "レバレッジ", reading: "Leverage", match: ["レバレッジ", "Leverage"], short: "DBがレシーバーの内側と外側のどちらに立つかという位置取り。" },
  { id: "double-team", term: "ダブルチーム", reading: "Double team", match: ["ダブルチーム"], short: "1人の守備選手を、2人のブロッカーで一緒に押すブロック。" },
  { id: "gap", term: "ギャップ", reading: "Gap", match: ["ギャップ"], short: "OLやTEの間のすき間。センターの両脇がA、ガードとタックルの間がB、タックルの外（TEとの間）がC、そのさらに外がDギャップ。" },
];

/** Every spelling → term, longest spelling first so "Cover 2 Man" style phrases match whole. */
export const glossaryMatchers = glossary
  .flatMap((term) => term.match.map((text) => ({ text, term })))
  .sort((a, b) => b.text.length - a.text.length);
