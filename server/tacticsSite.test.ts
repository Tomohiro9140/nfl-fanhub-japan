import express from "express";
import fs from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerTacticsSite } from "./tacticsSite";

let server: Server;
let base = "";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "tactics-"));

beforeAll(async () => {
  fs.mkdirSync(path.join(root, "assets"));
  fs.writeFileSync(path.join(root, "index.html"), "<h1>TACTICS</h1>");
  fs.writeFileSync(path.join(root, "favicon.svg"), "<svg/>");
  fs.writeFileSync(path.join(root, "assets", "app-abc.js"), "1");
  const app = express();
  registerTacticsSite(app, root);
  app.get("*", (_req, res) => res.send("FAN HUB"));
  await new Promise<void>(done => {
    server = app.listen(0, () => done());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const get = (url: string) => fetch(base + url, { redirect: "manual" });

describe("/tactics/ の配信", () => {
  it("トップを返し、HTML は毎回確認させる", async () => {
    const res = await get("/tactics/");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("TACTICS");
    expect(res.headers.get("cache-control")).toBe("no-cache");
  });

  it("/tactics は /tactics/ へ転送し、? 以降を保つ", async () => {
    const plain = await get("/tactics");
    expect(plain.status).toBe(301);
    expect(plain.headers.get("location")).toBe("/tactics/");
    expect((await get("/tactics?a=/b")).headers.get("location")).toBe("/tactics/?a=/b");
  });

  it("assets は長く保存させる", async () => {
    const res = await get("/tactics/assets/app-abc.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect((await get("/tactics/favicon.svg")).headers.get("cache-control")).toBe("public, max-age=3600");
  });

  it("無いファイルは Fan Hub の画面ではなく 404 を返す", async () => {
    for (const url of ["/tactics/none", "/tactics/assets/old.js", "/tactics/assets", "/tactics/assets/"]) {
      const res = await get(url);
      expect(res.status, url).toBe(404);
      expect(await res.text()).not.toContain("FAN HUB");
    }
  });

  it("似た名前の住所やほかのページは Fan Hub のまま", async () => {
    for (const url of ["/", "/tactics-news", "/atlas"]) {
      expect(await (await get(url)).text(), url).toBe("FAN HUB");
    }
  });
});
