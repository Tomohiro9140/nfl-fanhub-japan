import express, { type Express, type Request } from "express";
import path from "path";
import { fileURLToPath } from "url";

/**
 * NFL TACTICS（別リポジトリの静的サイト）を /tactics/ で配る。
 * ファイルは `pnpm tactics:update` が tactics-site/public に置く（手順は AGENTS.md）。
 * dist/ はビルドのたびに消えるので、その外に置いている。
 * server/ から実行しても、dist/index.js にまとめた後でも、1つ上がリポジトリのルートになる。
 */
export const TACTICS_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "tactics-site",
  "public"
);

function queryOf(req: Request) {
  const at = req.originalUrl.indexOf("?");
  return at < 0 ? "" : req.originalUrl.slice(at);
}

/** Fan Hub の画面を返す処理（SPA の fallback）より前に呼ぶこと。 */
export function registerTacticsSite(app: Express, root: string = TACTICS_ROOT) {
  app.use(
    "/tactics",
    // 末尾の / が無い住所は /tactics/ へそろえる
    (req, res, next) => {
      const pathname = req.originalUrl.split("?")[0];
      if (pathname.endsWith("/") || req.path !== "/") return next();
      res.redirect(301, `/tactics/${queryOf(req)}`);
    },
    express.static(root, {
      redirect: false,
      setHeaders(res, filePath) {
        const file = path.relative(root, filePath);
        if (file.startsWith(`assets${path.sep}`)) {
          // ファイル名に内容から作った記号が付くので、長く保存してよい
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        } else if (file.endsWith(".html")) {
          // 毎回サーバーに確認させ、更新をすぐ反映する
          res.setHeader("Cache-Control", "no-cache");
        } else {
          res.setHeader("Cache-Control", "public, max-age=3600");
        }
      },
    }),
    // 無いファイルに Fan Hub の画面を返さない
    (_req, res) => {
      res
        .status(404)
        .set("Cache-Control", "no-store")
        .type("text/plain; charset=utf-8")
        .send("404 ページが見つかりません");
    }
  );
}
