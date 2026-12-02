import { getOfficialArticleText } from "./newsJapaneseSummary";

interface SummaryResult {
  japaneseSummary: string;
  englishSummary?: string;
}

/** 要約する記事。PFT・CBS・ローカル紙は本文を取得せず、公開RSSの紹介文だけを使う */
export type ArticleForSummary = {
  title: string;
  summary: string | null;
  sourceUrl: string;
  sourceKind: "team_official" | "nfl_official" | "pft" | "cbs" | "local";
};

export type SummarySource = { kind: "article" | "brief"; text: string };

type LengthPlan = { min: number; max: number; paragraphs: string };

// 本文を読めた記事はしっかり、紹介文しかない記事は水増しせず短くまとめる
const LENGTH_PLANS: Record<SummarySource["kind"], LengthPlan> = {
  article: { min: 350, max: 450, paragraphs: "2 or 3" },
  brief: { min: 100, max: 220, paragraphs: "1 or 2" },
};
const MAX_SOURCE_CHARS = { article: 9_000, brief: 1_200 } as const;

/** 中身のない書き出し（記事の紹介に終始する表現） */
const META_PHRASES = /についての記事|を掲載して|を分析して(?:いる|います)|のレビュー|この記事では|本記事は|記事によると|と報じている記事/;

// NFL用語の訳し方をそろえるための対訳表
const GLOSSARY = `- Out → 欠場 / Doubtful → 出場は厳しい / Questionable → 出場微妙 / Limited (practice) → 練習に限定参加 / DNP → 練習不参加 / Full → 全体練習に参加
- Injured Reserve (IR) → 故障者リスト（IR） / Practice Squad → プラクティス・スクワッド / PUP → PUPリスト / Waived → ウェーバー公示 / Released → 解雇 / Signed → 契約
- Positions stay as abbreviations: QB, RB, WR, TE, OL, DL, EDGE, LB, CB, S, K, P
- Keep players' and coaches' names in their original English spelling (e.g. Patrick Mahomes). Team names may be written in katakana nicknames (e.g. チーフス, ペイトリオッツ).
- Down & distance, yards, scores and records must stay as numbers exactly as written in the source (e.g. 3rd&7, 28ヤード, 24-17, 6勝3敗).`;

/** NFL公式・チーム公式は本文を一時的に読み込み、読めなければRSSの紹介文に戻す */
export async function resolveSummarySource(item: ArticleForSummary): Promise<SummarySource | null> {
  const articleText = await getOfficialArticleText(item).catch(() => undefined);
  if (articleText) return { kind: "article", text: articleText.slice(0, MAX_SOURCE_CHARS.article) };
  const brief = item.summary?.trim();
  if (brief && brief.length >= 40) return { kind: "brief", text: brief.slice(0, MAX_SOURCE_CHARS.brief) };
  return null;
}

export function buildSummaryPrompt(title: string, source: SummarySource, feedback?: string) {
  const plan = LENGTH_PLANS[source.kind];
  const sourceLabel = source.kind === "article" ? "Full article text" : "Short RSS description (the full article is not available)";
  return `You are a professional NFL analyst writing for passionate Japanese NFL fans.
Write a Japanese summary of the article below.

[Accuracy rules — most important]
- Use ONLY facts stated in the source text. Never add statistics, quotes, injuries, scores, dates or opinions that are not in the source, and never guess.
- If the source is short, write a short summary. Do not pad it with general background or speculation.
- Keep every number, player name and team exactly as in the source.

[Content rules]
- Lead with the most important news (who / what / result), then supporting details, then the impact or what comes next if the source states it.
- DO NOT write meta-introductions or table-of-contents phrases such as "〜についての記事", "〜を掲載している", "〜を分析している", "この記事では" or "〜のレビュー". Describe the facts directly.

[Terminology]
${GLOSSARY}

[Format]
- Length: ${plan.min} to ${plan.max} Japanese characters.
- ${plan.paragraphs} paragraphs separated by a blank line (\\n\\n). Cohesive prose, no bullet points, no headings.
- Natural Japanese in the polite-neutral news style (である調 or です・ます調, but consistent).
${feedback ? `\n[Fix the previous attempt]\n${feedback}\n` : ""}
Article Title: ${title}
${sourceLabel}:
${source.text}`;
}

/** 要約の最低限の品質を確かめる。問題があれば理由を返す（やり直しの指示に使う） */
export function checkSummaryQuality(summary: string, kind: SummarySource["kind"]): string | null {
  const plan = LENGTH_PLANS[kind];
  const text = summary.trim();
  const japaneseChars = (text.match(/[぀-ヿ一-鿿]/g) ?? []).length;
  if (japaneseChars < text.length * 0.3) return "The summary must be written in Japanese.";
  if (META_PHRASES.test(text)) return "Remove meta phrases that describe the article itself; state the facts directly.";
  // 長さは厳密には求めない（短い記事を水増しさせないため、下限の6割を切ったときだけやり直す）
  if (text.length < plan.min * 0.6) return `The summary is too short. Write about ${plan.min} to ${plan.max} Japanese characters using only facts from the source.`;
  if (text.length > plan.max * 1.5) return `The summary is too long. Keep it within ${plan.max} Japanese characters.`;
  return null;
}

async function requestGeminiSummary(apiKey: string, prompt: string, kind: SummarySource["kind"]): Promise<string | null> {
  const model = "gemini-3.6-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(45_000),
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: "application/json",
            responseSchema: {
              type: "OBJECT",
              properties: {
                japaneseSummary: {
                  type: "STRING",
                  description: kind === "article"
                    ? "記事本文の事実だけで書いた350〜450字の日本語要約。2〜3段落（空行区切り）"
                    : "紹介文の事実だけで書いた100〜220字の日本語要約。1〜2段落（空行区切り）",
                },
              },
              required: ["japaneseSummary"],
            },
            temperature: 0.2,
            // 思考に使うトークンも含むため余裕を持たせる
            maxOutputTokens: 2048,
            // 少しだけ考えさせて、事実の取り違えや抜けを減らす
            thinkingConfig: {
              thinkingBudget: 512,
            },
          },
        }),
      });

      if (response.status === 503 && attempt === 1) {
        console.warn(`[Gemini API] 503 high demand on attempt 1. Retrying in 2s...`);
        await new Promise((res) => setTimeout(res, 2000));
        continue;
      }

      if (!response.ok) {
        const errText = await response.text();
        console.warn(`[Gemini API] ${model} returned ${response.status}: ${errText}`);
        return null;
      }

      const data = await response.json();
      const parts: Array<{ text?: string; thought?: boolean }> = data?.candidates?.[0]?.content?.parts ?? [];
      const contentText = parts.filter((part) => !part.thought && part.text).map((part) => part.text).join("");
      if (!contentText) return null;

      let cleaned = contentText.trim();
      if (cleaned.startsWith("```json")) {
        cleaned = cleaned.replace(/^```json\s*/, "").replace(/\s*```$/, "");
      } else if (cleaned.startsWith("```")) {
        cleaned = cleaned.replace(/^```\s*/, "").replace(/\s*```$/, "");
      }

      const parsed = JSON.parse(cleaned);
      return parsed.japaneseSummary?.trim() || null;
    } catch (error) {
      console.warn(`[Gemini API] Error on attempt ${attempt}:`, error instanceof Error ? error.message : error);
    }
  }
  return null;
}

export async function generateBilingualSummary(item: ArticleForSummary): Promise<SummaryResult | null> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    console.warn("[Gemini API] GEMINI_API_KEY is not set.");
    return null;
  }

  const source = await resolveSummarySource(item);
  if (!source) return null;

  let summary = await requestGeminiSummary(apiKey, buildSummaryPrompt(item.title, source), source.kind);
  if (!summary) return null;

  // 品質チェックに引っかかったら、理由を伝えて1回だけ作り直す
  const problem = checkSummaryQuality(summary, source.kind);
  if (problem) {
    const retried = await requestGeminiSummary(apiKey, buildSummaryPrompt(item.title, source, problem), source.kind);
    if (retried && !checkSummaryQuality(retried, source.kind)) summary = retried;
  }

  return { japaneseSummary: summary, englishSummary: "" };
}
