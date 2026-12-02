import { createLimiter } from "@/lib/limiter";

const SEARCH_ENDPOINT = "https://api.search.tinyfish.ai";
const FETCH_ENDPOINT = "https://api.fetch.tinyfish.ai";

const SEARCH_TIMEOUT_MS = 15_000;
const FETCH_TIMEOUT_MS = 150_000;
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_PARALLEL_TINYFISH = 4;

const tinyFishLimit = createLimiter(MAX_PARALLEL_TINYFISH);

let loggedFirstSearchRaw = false;

export class TinyFishApiError extends Error {
  status?: number;
  friendlyMessage: string;

  constructor(friendlyMessage: string, status?: number, rawMessage?: string) {
    super(rawMessage || friendlyMessage);
    this.name = "TinyFishApiError";
    this.status = status;
    this.friendlyMessage = friendlyMessage;
  }
}

export function mapTinyFishStatusToFriendly(status?: number): string {
  if (status === 401 || status === 403) return "Your API key looks wrong";
  if (status === 429) return "Too many requests, wait a minute";
  if (status === 402) return "Daily free limit reached";
  return "Couldn't reach TinyFish";
}

function getApiKey(): string {
  const key = process.env.TINYFISH_API_KEY?.trim();
  if (!key) {
    throw new TinyFishApiError("Your API key looks wrong", 401, "Missing TINYFISH_API_KEY");
  }
  return key;
}

async function fetchWith429Retry(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const attempt = async () => {
    try {
      return await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new TinyFishApiError(
        "Couldn't reach TinyFish",
        undefined,
        err instanceof Error ? err.message : String(err)
      );
    }
  };

  let res = await attempt();
  if (res.status === 429) {
    console.warn("[TinyFish] Hit 429 rate limit, retrying once after 3s...");
    await new Promise((r) => setTimeout(r, 3000));
    res = await attempt();
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new TinyFishApiError(
      mapTinyFishStatusToFriendly(res.status),
      res.status,
      `TinyFish HTTP ${res.status}: ${body.slice(0, 300)}`
    );
  }

  return res;
}

export interface TinyFishSearchResult {
  position?: number;
  title: string;
  snippet: string;
  url: string;
  site_name?: string;
  date?: string;
}

export interface TinyFishSearchParams {
  query: string;
  location?: string;
  language?: string;
  after_date?: string;
  include_domains?: string[];
  exclude_domains?: string[];
}

export async function searchTinyFish(
  params: TinyFishSearchParams
): Promise<TinyFishSearchResult[]> {
  const apiKey = getApiKey();
  const qs = new URLSearchParams();
  qs.set("query", params.query);
  qs.set("location", params.location ?? "IN");
  qs.set("language", params.language ?? "en");
  if (params.after_date) qs.set("after_date", params.after_date);
  if (params.include_domains && params.include_domains.length > 0) {
    qs.set("include_domains", params.include_domains.join(","));
  }
  if (params.exclude_domains && params.exclude_domains.length > 0) {
    qs.set("exclude_domains", params.exclude_domains.join(","));
  }

  const fullUrl = `${SEARCH_ENDPOINT}?${qs.toString()}`;

  return tinyFishLimit(async () => {
    const res = await fetchWith429Retry(
      fullUrl,
      {
        method: "GET",
        headers: {
          "X-API-Key": apiKey,
        },
      },
      SEARCH_TIMEOUT_MS
    );

    const data = await res.json();
    if (!loggedFirstSearchRaw) {
      loggedFirstSearchRaw = true;
      console.log(
        "[TinyFish Search] Raw first response:",
        JSON.stringify(data).slice(0, 2000)
      );
    }

    const results: TinyFishSearchResult[] = Array.isArray(data?.results)
      ? data.results
      : [];
    return results;
  });
}

export interface TinyFishFetchItem {
  url: string;
  final_url?: string;
  title?: string | null;
  text?: string;
}

export interface TinyFishFetchErrorItem {
  url?: string;
  error?: string;
  message?: string;
}

interface CacheEntry {
  item: TinyFishFetchItem;
  expiresAt: number;
}

const pageCache = new Map<string, CacheEntry>();

export function clearFetchCache() {
  pageCache.clear();
}

export async function fetchTinyFishUrls(urls: string[]): Promise<{
  results: Map<string, TinyFishFetchItem>;
  failed: Set<string>;
}> {
  const apiKey = getApiKey();
  const uniqueUrls = Array.from(new Set(urls.filter(Boolean)));
  const results = new Map<string, TinyFishFetchItem>();
  const failed = new Set<string>();
  const toFetch: string[] = [];
  const now = Date.now();

  for (const u of uniqueUrls) {
    const cached = pageCache.get(u);
    if (cached && cached.expiresAt > now) {
      results.set(u, cached.item);
    } else {
      toFetch.push(u);
    }
  }

  if (toFetch.length > 0) {
    const batches: string[][] = [];
    for (let i = 0; i < toFetch.length; i += 10) {
      batches.push(toFetch.slice(i, i + 10));
    }

    await Promise.all(
      batches.map((batch) =>
        tinyFishLimit(async () => {
          const res = await fetchWith429Retry(
            FETCH_ENDPOINT,
            {
              method: "POST",
              headers: {
                "X-API-Key": apiKey,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ urls: batch }),
            },
            FETCH_TIMEOUT_MS
          );

          const data = (await res.json()) as {
            results?: TinyFishFetchItem[];
            errors?: TinyFishFetchErrorItem[];
          };

          const returnedUrls = new Set<string>();
          if (Array.isArray(data.results)) {
            for (const item of data.results) {
              if (!item?.url) continue;
              returnedUrls.add(item.url);
              results.set(item.url, item);
              pageCache.set(item.url, {
                item,
                expiresAt: Date.now() + CACHE_TTL_MS,
              });
            }
          }

          if (Array.isArray(data.errors)) {
            for (const errItem of data.errors) {
              if (errItem?.url) {
                failed.add(errItem.url);
                console.warn(
                  `[TinyFish Fetch] Failed URL ${errItem.url}: ${errItem.error || errItem.message || "unknown"}`
                );
              }
            }
          }

          for (const requestedUrl of batch) {
            if (!returnedUrls.has(requestedUrl) && !results.has(requestedUrl)) {
              failed.add(requestedUrl);
            }
          }
        })
      )
    );
  }

  return { results, failed };
}
