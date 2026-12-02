import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getOfficialArticleText = vi.fn();
let failNextArticleFetch = false;
vi.mock("./newsJapaneseSummary", () => ({
  getOfficialArticleText: (...args: unknown[]) => {
    if (failNextArticleFetch) {
      failNextArticleFetch = false;
      return Promise.reject(new Error("timeout"));
    }
    return getOfficialArticleText(...args);
  },
}));

import { buildSummaryPrompt, checkSummaryQuality, generateBilingualSummary, resolveSummarySource, type ArticleForSummary } from "./geminiSummary";

const official: ArticleForSummary = { title: "Chiefs beat Bills", summary: "Kansas City won a close game on Sunday night behind its defense.", sourceUrl: "https://www.chiefs.com/news/x", sourceKind: "team_official" };
const pft: ArticleForSummary = { ...official, sourceUrl: "https://www.nbcsports.com/nfl/profootballtalk/x", sourceKind: "pft" };
const articleBody = "Patrick Mahomes threw for 312 yards and two touchdowns as the Chiefs beat the Bills 24-17. ".repeat(10);
const japanese = (length: number) => "チーフスはビルズに24-17で勝利し、Patrick Mahomesが312ヤードと2タッチダウンを記録した。".repeat(20).slice(0, length);

function geminiResponse(summary: string) {
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "考え中", thought: true }, { text: JSON.stringify({ japaneseSummary: summary }) }] } }] }), { status: 200 });
}

describe("article summary source", () => {
  beforeEach(() => getOfficialArticleText.mockReset());

  it("summarizes the full official article body when it can be read", async () => {
    getOfficialArticleText.mockResolvedValue(articleBody);
    expect(await resolveSummarySource(official)).toEqual({ kind: "article", text: articleBody });
  });

  it("falls back to the RSS description when the body is unavailable (PFT, CBS, local or a failed fetch)", async () => {
    getOfficialArticleText.mockResolvedValue(undefined);
    expect(await resolveSummarySource(pft)).toEqual({ kind: "brief", text: pft.summary });
    failNextArticleFetch = true;
    expect((await resolveSummarySource(official))?.kind).toBe("brief");
  });

  it("does not summarize when there is nothing but a title", async () => {
    getOfficialArticleText.mockResolvedValue(undefined);
    expect(await resolveSummarySource({ ...pft, summary: "Short." })).toBeNull();
  });
});

describe("summary prompt and quality check", () => {
  it("asks for a shorter summary and forbids padding when only the RSS description exists", () => {
    const prompt = buildSummaryPrompt("t", { kind: "brief", text: "desc" });
    expect(prompt).toContain("100 to 220 Japanese characters");
    expect(prompt).toContain("Use ONLY facts stated in the source text");
    expect(prompt).toContain("Questionable → 出場微妙");
    expect(buildSummaryPrompt("t", { kind: "article", text: "body" })).toContain("350 to 450 Japanese characters");
  });

  it("rejects meta phrases, English output and summaries far too short", () => {
    expect(checkSummaryQuality(japanese(380), "article")).toBeNull();
    expect(checkSummaryQuality(japanese(150), "brief")).toBeNull();
    expect(checkSummaryQuality(`この記事では${japanese(370)}`, "article")).toMatch(/meta phrases/);
    expect(checkSummaryQuality("The Chiefs beat the Bills 24-17 behind Patrick Mahomes. ".repeat(8), "article")).toMatch(/Japanese/);
    expect(checkSummaryQuality(japanese(120), "article")).toMatch(/too short/);
  });
});

describe("generateBilingualSummary", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    process.env.GEMINI_API_KEY = "test-key";
    getOfficialArticleText.mockReset().mockResolvedValue(articleBody);
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("ignores thought parts and returns the summary", async () => {
    fetchMock.mockResolvedValueOnce(geminiResponse(japanese(380)));
    expect((await generateBilingualSummary(official))?.japaneseSummary).toBe(japanese(380));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(body.contents[0].parts[0].text).toContain("Full article text");
  });

  it("retries once with feedback when the first summary fails the quality check", async () => {
    fetchMock.mockResolvedValueOnce(geminiResponse(`この記事では${japanese(370)}`)).mockResolvedValueOnce(geminiResponse(japanese(390)));
    expect((await generateBilingualSummary(official))?.japaneseSummary).toBe(japanese(390));
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body).contents[0].parts[0].text).toContain("[Fix the previous attempt]");
  });
});
