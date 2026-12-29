// NFL TACTICS を /tactics/ 用にビルドし、tactics-site/ を入れ替える。
//   使い方: pnpm tactics:update [Tactics のフォルダ]   （省略時は隣の ../nfl-play-tactics）
//   --allow-unmerged を付けると、main に入っていない版でも試せる（本番には使わない）
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SITE_URL = "https://nfl-fanhub.onrender.com/tactics/";
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const allowUnmerged = args.includes("--allow-unmerged");
const source = path.resolve(
  repoRoot,
  args.find(arg => !arg.startsWith("--")) ?? "../nfl-play-tactics"
);
const target = path.join(repoRoot, "tactics-site");

const git = (...params) =>
  execFileSync("git", params, { cwd: source, encoding: "utf8" }).trim();
const run = (params, env = {}) =>
  execFileSync("bun", params, {
    cwd: source,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
const stop = message => {
  console.error(`❌ ${message}`);
  process.exit(1);
};

if (!fs.existsSync(path.join(source, "src/data/playsData.ts")))
  stop(`Tactics のフォルダが見つかりません: ${source}`);
if (git("status", "--porcelain"))
  stop("Tactics に保存（コミット）していない変更があります。どの版か記録できないため中止します。");

const commit = git("rev-parse", "HEAD");
git("fetch", "--quiet", "origin", "main");
if (commit !== git("rev-parse", "FETCH_HEAD")) {
  const message = "Tactics のフォルダが最新の main と違います";
  if (!allowUnmerged) stop(`${message}。main に切り替えて git pull してからやり直してください。`);
  console.warn(`⚠️ ${message}（--allow-unmerged のため続行）`);
}

run(["install", "--frozen-lockfile"]);
run(["run", "build"], { VITE_BASE_PATH: "/tactics/", VITE_SITE_URL: SITE_URL });

// 入れ替える前に、/tactics/ 用に正しくビルドできたかを確かめる
const built = path.join(source, "dist/client");
const html = fs.readFileSync(path.join(built, "index.html"), "utf8");
if (!html.includes(`rel="canonical" href="${SITE_URL}"`)) stop("canonical がありません。");
const links = [...html.matchAll(/(?:src|href)="(\/[^"]*)"/g)].map(match => match[1]);
const files = links.filter(link => link.startsWith("/tactics/"));
if (!files.length) stop("/tactics/ のファイルが見つかりません。");
for (const link of links) {
  if (link === "/") continue; // Fan Hub のトップへ戻るリンク
  if (!link.startsWith("/tactics/") || !fs.existsSync(path.join(built, link.slice("/tactics/".length))))
    stop(`住所が正しくないファイルがあります: ${link}`);
}

fs.rmSync(path.join(target, "public"), { recursive: true, force: true });
// robots.txt はサイトのルートに置くものなので、/tactics/ には入れない
fs.cpSync(built, path.join(target, "public"), {
  recursive: true,
  filter: file => path.basename(file) !== "robots.txt",
});
fs.writeFileSync(
  path.join(target, "SOURCE.json"),
  `${JSON.stringify(
    {
      repository: "Tomohiro9140/nfl-play-tactics",
      commit,
      committedAt: git("show", "-s", "--format=%cI", "HEAD"),
      url: SITE_URL,
    },
    null,
    2
  )}\n`
);
console.log(`✅ tactics-site/ を Tactics ${commit.slice(0, 7)} に入れ替えました。PR を作って main に入れると公開されます。`);
process.exit(0);
