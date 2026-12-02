import {
  TRUSTED_SOURCES,
  type Category,
  type SourceEntry,
} from "@/config/sources";
import {
  extractOpportunitiesFromPage,
  GeminiApiError,
  triageSearchResults,
  understandUser,
} from "@/lib/gemini";
import { createLimiter } from "@/lib/limiter";
import {
  fetchTinyFishUrls,
  searchTinyFish,
  TinyFishApiError,
  type TinyFishSearchResult,
} from "@/lib/tinyfish";
import type {
  Opportunity,
  RadarSseEvent,
  SourceFetchStatus,
  SourceReport,
} from "@/lib/types";

const EXCLUDE_DOMAINS = [
  "instagram.com",
  "facebook.com",
  "x.com",
  "twitter.com",
  "linkedin.com",
  "youtube.com",
  "reddit.com",
  "pinterest.com",
  "quora.com",
  "medium.com",
];

const geminiExtractLimit = createLimiter(2);

function getTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function getDateDaysAgoIso(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

function getDomain(urlStr: string): string {
  try {
    return new URL(urlStr).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

function findSourceNameForUrl(url: string, sources: SourceEntry[]): string {
  const host = getDomain(url);
  for (const s of sources) {
    if (host === s.domain || host.endsWith(`.${s.domain}`)) {
      return s.name;
    }
  }
  return host || "Web Search";
}

function slugifyKeyword(keyword: string): string {
  return keyword
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function normalizeKey(title: string, org: string): string {
  const clean = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  return `${clean(title)}::${clean(org)}`;
}

function richnessScore(opp: Opportunity): number {
  let score = opp.fit_score;
  if (opp.deadline_iso) score += 5;
  if (opp.stipend_or_prize) score += 3;
  if (opp.evidence.length > 10) score += 2;
  if (opp.eligibility.length > 10) score += 1;
  return score;
}

export async function runRadarPipeline(
  input: {
    lookingFor: string;
    profile: string;
    categories: Category[];
  },
  emit: (event: RadarSseEvent) => void
) {
  const todayIso = getTodayIso();
  const afterDateIso = getDateDaysAgoIso(60);

  try {
    // =========================================================================
    // STEP 1 - UNDERSTAND (Gemini)
    // =========================================================================
    emit({
      type: "step",
      step: "understanding",
      message: "Understanding your profile and goals...",
    });

    const understood = await understandUser({
      lookingFor: input.lookingFor,
      profile: input.profile,
      selectedCategories: input.categories,
      todayIso,
    });

    console.log("[Radar Step 1] Understood:", {
      categories: understood.categories,
      keywords: understood.keywords,
      level: understood.level,
      location_preference: understood.location_preference,
      search_queries: understood.search_queries,
    });

    emit({ type: "understood", data: understood });

    // Determine active sources based on selected/inferred categories
    const activeSources = TRUSTED_SOURCES.filter((s) =>
      understood.categories.includes(s.category)
    );
    const activeDomains = Array.from(new Set(activeSources.map((s) => s.domain)));

    // =========================================================================
    // STEP 2 - GATHER (A: Search + B: Listing URLs in parallel)
    // =========================================================================
    emit({
      type: "step",
      step: "searching",
      message: `Searching ${activeSources.length} trusted sites and the web...`,
    });

    const searchPromises: Promise<TinyFishSearchResult[]>[] =
      understood.search_queries.map((query) =>
        searchTinyFish({
          query,
          location: "IN",
          language: "en",
          after_date: afterDateIso,
          include_domains: activeDomains,
        }).catch((err) => {
          if (err instanceof TinyFishApiError && (err.status === 401 || err.status === 402)) {
            throw err;
          }
          console.warn(`[Radar Step 2A] Search failed for "${query}":`, err);
          return [];
        })
      );

    // Extra open-web search with best query
    if (understood.search_queries[0]) {
      searchPromises.push(
        searchTinyFish({
          query: understood.search_queries[0],
          location: "IN",
          language: "en",
          after_date: afterDateIso,
          exclude_domains: EXCLUDE_DOMAINS,
        }).catch((err) => {
          if (err instanceof TinyFishApiError && (err.status === 401 || err.status === 402)) {
            throw err;
          }
          console.warn("[Radar Step 2A] Open-web search failed:", err);
          return [];
        })
      );
    }

    // B) Prepare listing URLs + Internshala keyword URLs
    const listingUrls = activeSources.map((s) => s.url);
    const internshalaActive = activeSources.some(
      (s) => s.domain === "internshala.com"
    );
    const internshalaKeywordUrls: string[] = [];
    if (internshalaActive) {
      for (const kw of understood.keywords.slice(0, 2)) {
        const slug = slugifyKeyword(kw);
        if (slug) {
          internshalaKeywordUrls.push(
            `https://internshala.com/internships/${slug}-internship/`
          );
        }
      }
    }

    const searchResultBatches = await Promise.all(searchPromises);

    // Merge, dedupe by URL, max 3 URLs per domain
    const seenUrls = new Set<string>();
    const domainCounts = new Map<string, number>();
    const mergedSearchResults: TinyFishSearchResult[] = [];

    for (const batch of searchResultBatches) {
      for (const r of batch) {
        if (!r?.url || seenUrls.has(r.url)) continue;
        const dom = getDomain(r.url);
        const count = domainCounts.get(dom) ?? 0;
        if (count >= 3) continue;
        seenUrls.add(r.url);
        domainCounts.set(dom, count + 1);
        mergedSearchResults.push(r);
      }
    }

    console.log(
      `[Radar Step 2] Found ${mergedSearchResults.length} unique search results (max 3/domain), plus ${listingUrls.length} listing URLs and ${internshalaKeywordUrls.length} Internshala keyword URLs.`
    );

    // =========================================================================
    // STEP 3 - TRIAGE SEARCH RESULTS (Gemini)
    // =========================================================================
    const triaged = await triageSearchResults({
      results: mergedSearchResults,
      keywords: understood.keywords,
      todayIso,
    });

    console.log("[Radar Step 3] Triaged URLs:", triaged);

    // =========================================================================
    // STEP 4 - FETCH
    // =========================================================================
    emit({
      type: "step",
      step: "reading",
      message: "Reading live opportunity pages...",
    });

    const triagedUrls = triaged.map((t) => t.url);
    const allFetchUrls = Array.from(
      new Set([...listingUrls, ...internshalaKeywordUrls, ...triagedUrls])
    );

    for (const url of allFetchUrls) {
      emit({
        type: "reading_page",
        url,
        label: findSourceNameForUrl(url, TRUSTED_SOURCES),
        status: "fetching",
      });
    }

    const { results: fetchedMap, failed: failedSet } =
      await fetchTinyFishUrls(allFetchUrls);

    const internshalaKeywordSet = new Set(internshalaKeywordUrls);
    const pagesToExtract: Array<{
      url: string;
      sourceName: string;
      text: string;
    }> = [];

    const sourceStatusMap = new Map<string, SourceFetchStatus>();

    for (const url of allFetchUrls) {
      const sourceName = findSourceNameForUrl(url, TRUSTED_SOURCES);
      const item = fetchedMap.get(url);
      const text = item?.text ?? "";
      const chars = text.length;

      let status: "ok" | "thin" | "failed";
      if (failedSet.has(url) || !item) {
        status = "failed";
      } else if (chars >= 500) {
        status = "ok";
      } else {
        status = "thin";
      }

      console.log(
        `[Radar Step 4] Fetched ${url} (${sourceName}) -> status=${status}, chars=${chars}`
      );

      emit({
        type: "reading_page",
        url,
        label: sourceName,
        status,
        chars,
      });

      // Record status for primary source listing URLs
      const matchingSource = activeSources.find((s) => s.url === url);
      if (matchingSource) {
        sourceStatusMap.set(matchingSource.name, status);
      }

      // Ignore Internshala keyword URLs if failed or thin
      if (internshalaKeywordSet.has(url) && status !== "ok") {
        continue;
      }

      if (status !== "failed" && chars >= 150) {
        pagesToExtract.push({ url, sourceName, text });
      }
    }

    // =========================================================================
    // STEP 5 - EXTRACT AND MATCH (Gemini, max 2 parallel + paced to respect RPM)
    // =========================================================================
    const prioritizedPages = [...pagesToExtract]
      .sort((a, b) => b.text.length - a.text.length)
      .slice(0, 12);

    emit({
      type: "step",
      step: "matching",
      message: `Matching opportunities across ${prioritizedPages.length} pages...`,
    });

    const extractedPerPage = await Promise.all(
      prioritizedPages.map((page) =>
        geminiExtractLimit(async () => {
          try {
            const items = await extractOpportunitiesFromPage({
              text: page.text,
              url: page.url,
              sourceName: page.sourceName,
              todayIso,
              keywords: understood.keywords,
              profile: input.profile,
            });
            console.log(
              `[Radar Step 5] Extracted ${items.length} items from ${page.url}`
            );
            await new Promise((r) => setTimeout(r, 350));
            return items;
          } catch (err) {
            if (err instanceof GeminiApiError && err.status === 401) {
              throw err;
            }
            console.warn(
              `[Radar Step 5] Skipping ${page.url} due to extraction error:`,
              err instanceof Error ? err.message : err
            );
            return [];
          }
        })
      )
    );

    const allExtracted = extractedPerPage.flat();
    console.log(`[Radar Step 5] Total items extracted: ${allExtracted.length}`);

    // =========================================================================
    // STEP 6 - VALIDATE AND RANK (in code)
    // =========================================================================
    let droppedExpired = 0;
    const validItems: Opportunity[] = [];

    for (const item of allExtracted) {
      if (item.deadline_iso && item.deadline_iso < todayIso) {
        droppedExpired++;
        continue;
      }
      validItems.push(item);
    }

    console.log(
      `[Radar Step 6] Dropped ${droppedExpired} expired items (before ${todayIso}). Remaining: ${validItems.length}`
    );

    // Dedupe by normalized title + organization, keeping the one with more info
    const dedupedMap = new Map<string, Opportunity>();
    for (const item of validItems) {
      const key = normalizeKey(item.title, item.organization);
      const existing = dedupedMap.get(key);
      if (!existing || richnessScore(item) > richnessScore(existing)) {
        dedupedMap.set(key, item);
      }
    }

    const ranked = Array.from(dedupedMap.values())
      .sort((a, b) => {
        if (b.fit_score !== a.fit_score) {
          return b.fit_score - a.fit_score;
        }
        if (a.deadline_iso && b.deadline_iso) {
          return a.deadline_iso.localeCompare(b.deadline_iso);
        }
        if (a.deadline_iso) return -1;
        if (b.deadline_iso) return 1;
        return 0;
      })
      .slice(0, 30);

    // Count opportunities per source
    const sourceOppCounts = new Map<string, number>();
    for (const item of ranked) {
      sourceOppCounts.set(
        item.source_name,
        (sourceOppCounts.get(item.source_name) ?? 0) + 1
      );
    }

    const sourceReports: SourceReport[] = TRUSTED_SOURCES.map((s) => {
      const isActive = activeSources.some((a) => a.name === s.name);
      return {
        name: s.name,
        url: s.url,
        domain: s.domain,
        category: s.category,
        jsHeavy: s.jsHeavy,
        status: isActive ? (sourceStatusMap.get(s.name) ?? "unused") : "unused",
        opportunitiesCount: sourceOppCounts.get(s.name) ?? 0,
      };
    });

    emit({
      type: "results",
      opportunities: ranked,
      sources: sourceReports,
      stats: {
        totalExtracted: allExtracted.length,
        droppedExpired,
        totalReturned: ranked.length,
      },
    });

    emit({
      type: "step",
      step: "done",
      message: `Found ${ranked.length} live opportunities.`,
    });
  } catch (err) {
    console.error("[Radar Pipeline Error]", err);
    if (err instanceof TinyFishApiError || err instanceof GeminiApiError) {
      emit({
        type: "error",
        message: err.friendlyMessage,
        code: err.status,
      });
    } else {
      emit({
        type: "error",
        message: "Something went wrong while scanning opportunities.",
      });
    }
  }
}
