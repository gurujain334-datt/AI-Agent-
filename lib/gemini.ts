import { GoogleGenAI } from "@google/genai";
import { ALL_CATEGORIES, type Category } from "@/config/sources";
import type { TinyFishSearchResult } from "@/lib/tinyfish";
import type { Opportunity, UnderstandResult } from "@/lib/types";

export class GeminiApiError extends Error {
  status?: number;
  friendlyMessage: string;

  constructor(friendlyMessage: string, status?: number, rawMessage?: string) {
    super(rawMessage || friendlyMessage);
    this.name = "GeminiApiError";
    this.status = status;
    this.friendlyMessage = friendlyMessage;
  }
}

function getGeminiClient(): { ai: GoogleGenAI; model: string } {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new GeminiApiError(
      "Your API key looks wrong",
      401,
      "Missing GEMINI_API_KEY"
    );
  }
  const model = process.env.GEMINI_MODEL?.trim() || "gemini-3.5-flash-lite";
  return { ai: new GoogleGenAI({ apiKey }), model };
}

function getErrorStatus(err: unknown): number | undefined {
  if (err && typeof err === "object" && "status" in err) {
    const s = (err as { status?: unknown }).status;
    if (typeof s === "number") return s;
  }
  return undefined;
}

function mapGeminiError(err: unknown): GeminiApiError {
  if (err instanceof GeminiApiError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  const status = getErrorStatus(err);
  console.error("[Gemini] Error:", status ?? "", msg);
  const lower = msg.toLowerCase();
  if (
    status === 401 ||
    status === 403 ||
    lower.includes("401") ||
    lower.includes("403") ||
    lower.includes("api_key_invalid") ||
    lower.includes("api key not valid")
  ) {
    return new GeminiApiError("Your API key looks wrong", 401, msg);
  }
  if (
    status === 429 ||
    lower.includes("429") ||
    lower.includes("quota") ||
    lower.includes("rate")
  ) {
    return new GeminiApiError("Too many requests, wait a minute", 429, msg);
  }
  if (status === 503 || lower.includes("503") || lower.includes("unavailable")) {
    return new GeminiApiError(
      "Gemini is temporarily busy (high demand). Please try again in a moment.",
      503,
      msg
    );
  }
  if (status === 404 || lower.includes("404") || lower.includes("not found")) {
    return new GeminiApiError(
      "Configured GEMINI_MODEL was not found. Check GEMINI_MODEL in .env.local.",
      404,
      msg
    );
  }
  return new GeminiApiError(
    "Couldn't reach Gemini AI. Please try again.",
    status,
    msg
  );
}

function parseJsonResponse<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  const cleaned = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const objStart = cleaned.indexOf("{");
    const arrStart = cleaned.indexOf("[");
    const start =
      objStart === -1
        ? arrStart
        : arrStart === -1
          ? objStart
          : Math.min(objStart, arrStart);
    const end =
      start !== -1 && cleaned[start] === "["
        ? cleaned.lastIndexOf("]")
        : cleaned.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1)) as T;
      } catch {
        // fall through
      }
    }
    console.warn("[LLM] Failed to parse JSON response:", cleaned.slice(0, 300));
    return fallback;
  }
}

async function callOpenRouterWithRetry(
  apiKey: string,
  model: string,
  prompt: string
): Promise<string | undefined> {
  const delays = [2000, 4000, 8000];
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    let res: Response;
    try {
      res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "HTTP-Referer": "http://localhost:3000",
          "X-Title": "Opportunity Radar",
        },
        body: JSON.stringify({
          model,
          messages: [
            {
              role: "system",
              content:
                "You are a precise JSON API. Respond with valid JSON only, with no markdown fences or extra commentary.",
            },
            { role: "user", content: prompt },
          ],
        }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      if (attempt < delays.length) {
        await new Promise((r) => setTimeout(r, delays[attempt]));
        continue;
      }
      throw new GeminiApiError(
        "Couldn't reach OpenRouter. Please try again.",
        undefined,
        err instanceof Error ? err.message : String(err)
      );
    }

    if (res.ok) {
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      return data.choices?.[0]?.message?.content;
    }

    const body = await res.text().catch(() => "");
    const isTransient = res.status === 429 || res.status === 502 || res.status === 503;
    if (isTransient && attempt < delays.length) {
      console.warn(
        `[OpenRouter] ${model} returned ${res.status}, retrying in ${delays[attempt]}ms...`
      );
      await new Promise((r) => setTimeout(r, delays[attempt]));
      continue;
    }

    console.error("[OpenRouter] Error:", res.status, body.slice(0, 300));
    if (res.status === 401 || res.status === 403) {
      throw new GeminiApiError("Your API key looks wrong", res.status, body);
    }
    if (res.status === 402) {
      throw new GeminiApiError("Daily free limit reached", res.status, body);
    }
    if (res.status === 429) {
      throw new GeminiApiError(
        "Too many requests, wait a minute",
        res.status,
        body
      );
    }
    throw new GeminiApiError(
      "OpenRouter is temporarily unavailable. Please try again.",
      res.status,
      body
    );
  }
  return undefined;
}

const FALLBACK_FLASH_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.5-flash",
  "gemini-flash-latest",
];

async function callModelWithRetry(
  ai: GoogleGenAI,
  model: string,
  prompt: string
): Promise<string | undefined> {
  const delays = [2000, 4000, 8000];
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          responseMimeType: "application/json",
        },
      });
      return response.text;
    } catch (err) {
      const status = getErrorStatus(err);
      const isTransient = status === 503 || status === 429;
      if (isTransient && attempt < delays.length) {
        console.warn(
          `[Gemini] ${model} returned ${status}, retrying in ${delays[attempt]}ms...`
        );
        await new Promise((r) => setTimeout(r, delays[attempt]));
        continue;
      }
      throw err;
    }
  }
  return undefined;
}

async function generateJson<T>(prompt: string, fallback: T): Promise<T> {
  const openRouterKey = process.env.OPENROUTER_API_KEY?.trim();
  if (openRouterKey) {
    const model =
      process.env.OPENROUTER_MODEL?.trim() || "openrouter/free";
    const text = await callOpenRouterWithRetry(openRouterKey, model, prompt);
    return parseJsonResponse<T>(text, fallback);
  }

  const { ai, model } = getGeminiClient();
  const candidates = [
    model,
    ...FALLBACK_FLASH_MODELS.filter((m) => m !== model),
  ];

  let lastErr: unknown;
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    try {
      const text = await callModelWithRetry(ai, candidate, prompt);
      return parseJsonResponse<T>(text, fallback);
    } catch (err) {
      lastErr = err;
      const status = getErrorStatus(err);
      const canFallback =
        i < candidates.length - 1 &&
        (status === 503 || status === 404 || status === 429);
      if (canFallback) {
        console.warn(
          `[Gemini] ${candidate} failed (${status}), falling back to ${candidates[i + 1]}...`
        );
        continue;
      }
      throw mapGeminiError(err);
    }
  }
  throw mapGeminiError(lastErr);
}

export async function understandUser(params: {
  lookingFor: string;
  profile: string;
  selectedCategories: Category[];
  todayIso: string;
}): Promise<UnderstandResult> {
  const { lookingFor, profile, selectedCategories, todayIso } = params;
  const categoryInstruction =
    selectedCategories.length > 0
      ? `The user selected these categories: ${selectedCategories.join(", ")}. Prefer these categories.`
      : `Choose the best matching categories from: ${ALL_CATEGORIES.join(", ")}.`;

  const prompt = `You are helping an Indian college student find live opportunities.
Today's date is ${todayIso}.

Student's request ("What are you looking for?"):
${lookingFor}

Student's profile:
${profile}

${categoryInstruction}

Return a single JSON object with these exact keys:
{
  "categories": [array of 1 to 6 categories from: ${ALL_CATEGORIES.map((c) => `"${c}"`).join(", ")}],
  "keywords": [5 to 8 specific keywords, e.g. "machine learning", "NLP", "Python", "stipend"],
  "skills": [array of technical or domain skills extracted from the profile/request],
  "level": "1st year" | "2nd year" | "3rd year" | "final year" | "graduate",
  "location_preference": "remote" | "<city>" | "any",
  "search_queries": [5 short, specific search queries combining keywords with opportunity words like "internship apply", "hackathon registration open", "scholarship 2026-27 last date", "fellowship 2027 apply"]
}`;

  const fallback: UnderstandResult = {
    categories:
      selectedCategories.length > 0 ? selectedCategories : ["Internships", "Hackathons"],
    keywords: lookingFor
      .split(/[\s,]+/)
      .filter((w) => w.length > 2)
      .slice(0, 6),
    skills: [],
    level: "3rd year",
    location_preference: "any",
    search_queries: [
      `${lookingFor} apply India`,
      `${lookingFor} registration open`,
    ],
  };

  const parsed = await generateJson<Partial<UnderstandResult>>(prompt, fallback);
  const validCategories = (parsed.categories ?? []).filter((c): c is Category =>
    ALL_CATEGORIES.includes(c as Category)
  );

  return {
    categories:
      selectedCategories.length > 0
        ? selectedCategories
        : validCategories.length > 0
          ? validCategories
          : fallback.categories,
    keywords:
      Array.isArray(parsed.keywords) && parsed.keywords.length > 0
        ? parsed.keywords.slice(0, 8)
        : fallback.keywords,
    skills: Array.isArray(parsed.skills) ? parsed.skills : [],
    level: parsed.level || fallback.level,
    location_preference: parsed.location_preference || "any",
    search_queries:
      Array.isArray(parsed.search_queries) && parsed.search_queries.length > 0
        ? parsed.search_queries.slice(0, 5)
        : fallback.search_queries,
  };
}

export interface TriagedUrl {
  url: string;
  reason: string;
}

export async function triageSearchResults(params: {
  results: TinyFishSearchResult[];
  keywords: string[];
  todayIso: string;
}): Promise<TriagedUrl[]> {
  const { results, keywords, todayIso } = params;
  if (results.length === 0) return [];

  const compactResults = results.map((r, i) => ({
    index: i,
    title: r.title,
    snippet: r.snippet?.slice(0, 280),
    url: r.url,
    date: r.date || null,
  }));

  const prompt = `You are triaging web search results for an Indian college student.
Today's date is ${todayIso}.
Target keywords: ${keywords.join(", ")}.

Search results:
${JSON.stringify(compactResults, null, 2)}

Pick up to 8 of the MOST promising URLs that look like a SPECIFIC opportunity page (an actual internship, hackathon, competition, scholarship, fellowship, or open-source program) or a live listing page.
REJECT:
- Listicles ("top 10", "best", "how to", "tips", "guide")
- News recaps or blog posts
- Winners/results announcement pages
- Anything clearly past its deadline or from an expired cycle relative to ${todayIso}

Return a JSON array of objects:
[
  { "url": "https://...", "reason": "short reason why this is promising" }
]`;

  const parsed = await generateJson<TriagedUrl[]>(prompt, []);
  if (!Array.isArray(parsed)) return [];
  const validUrls = new Set(results.map((r) => r.url));
  return parsed
    .filter((item) => item && typeof item.url === "string" && validUrls.has(item.url))
    .slice(0, 8);
}

export async function extractOpportunitiesFromPage(params: {
  text: string;
  url: string;
  sourceName: string;
  todayIso: string;
  keywords: string[];
  profile: string;
}): Promise<Opportunity[]> {
  const { text, url, sourceName, todayIso, keywords, profile } = params;
  const truncatedText = text.slice(0, 20_000);

  const prompt = `You are extracting live student opportunities from a web page.
Page URL: ${url}
Source Name: ${sourceName}
Today's date: ${todayIso}
Student keywords: ${keywords.join(", ")}
Student profile: ${profile}

Extract ONLY real, specific opportunities that are currently open or upcoming as of today (${todayIso}). Ignore ads, navigation, and expired items. If the page only shows past dates or the program is between cycles, return an empty array. NEVER invent or guess deadlines.

Return a JSON array, max 10 items:
[
  {
    "title": "string",
    "organization": "string",
    "type": "Internship" | "Hackathon" | "Competition" | "Scholarship" | "Fellowship" | "Open Source",
    "mode": "Online" | "In-person" | "Hybrid" | "Remote" | "Unknown",
    "location": "string (e.g. Remote, Bengaluru, India, Global)",
    "deadline_text": "string (exact deadline text or 'Not listed')",
    "deadline_iso": "YYYY-MM-DD" or null,
    "eligibility": "one concise line",
    "stipend_or_prize": "string or null",
    "link": "the specific opportunity URL if present in the page, otherwise ${url}",
    "evidence": "short verbatim quote from the page showing the deadline or open status",
    "keyword_matches": ["matching user keywords"],
    "fit_score": 1 to 10 integer (based on keywords, skills, level, location),
    "why_it_fits": "one sentence written directly to the student"
  }
]

Page text:
${truncatedText}`;

  const parsed = await generateJson<Array<Partial<Opportunity>>>(prompt, []);
  if (!Array.isArray(parsed)) return [];

  return parsed.slice(0, 10).map((item) => ({
    title: String(item.title || "Untitled Opportunity").trim(),
    organization: String(item.organization || sourceName).trim(),
    type: normalizeType(item.type),
    mode: normalizeMode(item.mode),
    location: String(item.location || "India / Online").trim(),
    deadline_text: String(item.deadline_text || "Not listed").trim(),
    deadline_iso:
      typeof item.deadline_iso === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.deadline_iso)
        ? item.deadline_iso
        : null,
    eligibility: String(item.eligibility || "Check opportunity page").trim(),
    stipend_or_prize: item.stipend_or_prize ? String(item.stipend_or_prize).trim() : null,
    link: safeUrl(item.link, url),
    evidence: String(item.evidence || "").trim(),
    keyword_matches: Array.isArray(item.keyword_matches)
      ? item.keyword_matches.map(String)
      : [],
    fit_score: Math.min(10, Math.max(1, Math.round(Number(item.fit_score) || 5))),
    why_it_fits: String(item.why_it_fits || "Matches your profile and search.").trim(),
    source_name: sourceName,
  }));
}

function normalizeType(val: unknown): Opportunity["type"] {
  const valid: Opportunity["type"][] = [
    "Internship",
    "Hackathon",
    "Competition",
    "Scholarship",
    "Fellowship",
    "Open Source",
  ];
  return valid.includes(val as Opportunity["type"])
    ? (val as Opportunity["type"])
    : "Internship";
}

function normalizeMode(val: unknown): Opportunity["mode"] {
  const valid: Opportunity["mode"][] = [
    "Online",
    "In-person",
    "Hybrid",
    "Remote",
    "Unknown",
  ];
  return valid.includes(val as Opportunity["mode"])
    ? (val as Opportunity["mode"])
    : "Unknown";
}

function safeUrl(candidate: unknown, fallback: string): string {
  if (typeof candidate !== "string") return fallback;
  const trimmed = candidate.trim();
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return trimmed;
  }
  return fallback;
}
