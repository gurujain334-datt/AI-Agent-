"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowUpRight,
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  Filter,
  Loader2,
  MapPin,
  Moon,
  Radar,
  Search,
  Sparkles,
  Sun,
  Wallet,
} from "lucide-react";
import {
  ALL_CATEGORIES,
  TRUSTED_SOURCES,
  type Category,
} from "@/config/sources";
import type {
  Opportunity,
  OpportunityType,
  RadarSseEvent,
  RadarStepId,
  SourceReport,
  UnderstandResult,
} from "@/lib/types";

const STEP_ORDER: Array<{ id: RadarStepId; label: string }> = [
  { id: "understanding", label: "Understanding you" },
  { id: "searching", label: "Searching trusted sites" },
  { id: "reading", label: "Reading pages" },
  { id: "matching", label: "Matching" },
  { id: "done", label: "Done" },
];

const EXAMPLES = [
  {
    label: "Paid AI/ML internship, 3rd year B.Tech",
    lookingFor: "Paid AI/ML or Data Science internship, remote or Bengaluru",
    profile:
      "B.Tech CSE 3rd year student in Pune. Skills: Python, PyTorch, scikit-learn, NLP, FastAPI. Built two RAG projects and looking for a summer/remote paid internship.",
    categories: ["Internships"] as Category[],
  },
  {
    label: "Hackathons for beginners in web dev",
    lookingFor: "Beginner-friendly online or India hackathons in web dev or AI",
    profile:
      "2nd year B.E. IT student in Mumbai. Skills: React, Next.js, TypeScript, Tailwind CSS, Node.js. First-time hackathon participant looking to build and ship.",
    categories: ["Hackathons"] as Category[],
  },
  {
    label: "Scholarships for engineering students",
    lookingFor: "Merit or need-based scholarships and research fellowships for B.Tech students",
    profile:
      "2nd year B.Tech ECE student in Delhi with 8.9 CGPA. Interested in embedded systems, VLSI, and undergraduate research funding in India.",
    categories: ["Scholarships", "Fellowships"] as Category[],
  },
];

const TYPE_BADGE_COLORS: Record<OpportunityType, string> = {
  Internship:
    "bg-indigo-50 text-indigo-700 ring-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-800",
  Hackathon:
    "bg-violet-50 text-violet-700 ring-violet-200 dark:bg-violet-950/60 dark:text-violet-300 dark:ring-violet-800",
  Competition:
    "bg-amber-50 text-amber-700 ring-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800",
  Scholarship:
    "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800",
  Fellowship:
    "bg-sky-50 text-sky-700 ring-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:ring-sky-800",
  "Open Source":
    "bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800",
};

interface ReadingPagePill {
  url: string;
  label: string;
  status: "fetching" | "ok" | "thin" | "failed";
  chars?: number;
}

function daysUntil(isoDate: string | null): number | null {
  if (!isoDate) return null;
  const today = new Date();
  const todayUtc = Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    today.getUTCDate()
  );
  const [y, m, d] = isoDate.split("-").map(Number);
  if (!y || !m || !d) return null;
  const targetUtc = Date.UTC(y, m - 1, d);
  return Math.round((targetUtc - todayUtc) / (1000 * 60 * 60 * 24));
}

function fitCircleClasses(score: number): string {
  if (score >= 8) {
    return "border-emerald-500 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300";
  }
  if (score >= 5) {
    return "border-amber-500 bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300";
  }
  return "border-slate-300 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400";
}

export default function HomePage() {
  const [mounted, setMounted] = useState(false);
  const [darkMode, setDarkMode] = useState(false);
  const [lookingFor, setLookingFor] = useState("");
  const [profile, setProfile] = useState("");
  const [selectedCategories, setSelectedCategories] = useState<Category[]>([]);

  const [isSearching, setIsSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [currentStep, setCurrentStep] = useState<RadarStepId | null>(null);
  const [stepMessage, setStepMessage] = useState("");
  const [understood, setUnderstood] = useState<UnderstandResult | null>(null);
  const [readingPages, setReadingPages] = useState<Record<string, ReadingPagePill>>({});
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [sourcesReport, setSourcesReport] = useState<SourceReport[]>(() =>
    TRUSTED_SOURCES.map((s) => ({
      ...s,
      status: "unused",
      opportunitiesCount: 0,
    }))
  );
  const [stats, setStats] = useState<{
    totalExtracted: number;
    droppedExpired: number;
    totalReturned: number;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters & sorting
  const [typeFilter, setTypeFilter] = useState<OpportunityType | "All">("All");
  const [closingSoonOnly, setClosingSoonOnly] = useState(false);
  const [sortBy, setSortBy] = useState<"fit" | "deadline">("fit");
  const [sourcesOpen, setSourcesOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setMounted(true);
    const prefersDark =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches;
    setDarkMode(prefersDark);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
  }, [darkMode]);

  const toggleCategory = (cat: Category) => {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
  };

  const applyExample = (ex: (typeof EXAMPLES)[number]) => {
    setLookingFor(ex.lookingFor);
    setProfile(ex.profile);
    setSelectedCategories(ex.categories);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lookingFor.trim() || isSearching) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsSearching(true);
    setHasSearched(true);
    setErrorMsg(null);
    setCurrentStep("understanding");
    setStepMessage("Starting Opportunity Radar...");
    setUnderstood(null);
    setReadingPages({});
    setOpportunities([]);
    setStats(null);
    setTypeFilter("All");
    setClosingSoonOnly(false);

    try {
      const res = await fetch("/api/radar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lookingFor,
          profile,
          categories: selectedCategories,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || "Could not start search.");
      }

      if (!res.body) {
        throw new Error("Streaming response unavailable.");
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const chunks = buffer.split("\n\n");
        buffer = chunks.pop() || "";

        for (const chunk of chunks) {
          const line = chunk
            .split("\n")
            .find((l) => l.startsWith("data: "));
          if (!line) continue;
          const jsonStr = line.slice(6);
          let event: RadarSseEvent;
          try {
            event = JSON.parse(jsonStr);
          } catch {
            continue;
          }

          if (event.type === "step") {
            setCurrentStep(event.step);
            setStepMessage(event.message);
          } else if (event.type === "understood") {
            setUnderstood(event.data);
          } else if (event.type === "reading_page") {
            setReadingPages((prev) => ({
              ...prev,
              [event.url]: {
                url: event.url,
                label: event.label,
                status: event.status,
                chars: event.chars,
              },
            }));
          } else if (event.type === "results") {
            setOpportunities(event.opportunities);
            setSourcesReport(event.sources);
            setStats(event.stats);
          } else if (event.type === "error") {
            setErrorMsg(event.message);
          }
        }
      }
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        setErrorMsg(
          err instanceof Error ? err.message : "Something went wrong."
        );
      }
    } finally {
      setIsSearching(false);
    }
  };

  const filteredOpportunities = useMemo(() => {
    let list = [...opportunities];

    if (typeFilter !== "All") {
      list = list.filter((o) => o.type === typeFilter);
    }

    if (closingSoonOnly) {
      list = list.filter((o) => {
        const d = daysUntil(o.deadline_iso);
        return d !== null && d >= 0 && d <= 14;
      });
    }

    list.sort((a, b) => {
      if (sortBy === "deadline") {
        if (a.deadline_iso && b.deadline_iso) {
          return a.deadline_iso.localeCompare(b.deadline_iso);
        }
        if (a.deadline_iso) return -1;
        if (b.deadline_iso) return 1;
        return b.fit_score - a.fit_score;
      }
      if (b.fit_score !== a.fit_score) return b.fit_score - a.fit_score;
      if (a.deadline_iso && b.deadline_iso) {
        return a.deadline_iso.localeCompare(b.deadline_iso);
      }
      if (a.deadline_iso) return -1;
      if (b.deadline_iso) return 1;
      return 0;
    });

    return list;
  }, [opportunities, typeFilter, closingSoonOnly, sortBy]);

  const currentStepIdx = currentStep
    ? STEP_ORDER.findIndex((s) => s.id === currentStep)
    : -1;

  const pagePills = Object.values(readingPages);

  return (
    <div className="min-h-screen pb-16">
      {/* Top Navbar */}
      <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/80 backdrop-blur-md dark:border-slate-800/80 dark:bg-slate-950/80">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
              <Radar className="h-5 w-5" />
            </div>
            <span className="text-base font-semibold tracking-tight">
              Opportunity Radar
            </span>
          </div>
          {mounted ? (
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              aria-label="Toggle dark mode"
              className="rounded-lg border border-slate-200 p-2 text-slate-600 transition hover:bg-slate-100 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-900"
            >
              {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          ) : (
            <div className="h-8 w-8 rounded-lg border border-slate-200 dark:border-slate-800" />
          )}
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 pt-8 sm:px-6 sm:pt-12">
        {/* Hero */}
        <section className="mx-auto max-w-3xl text-center">
          <div className="mb-3 inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-3 py-1 text-xs font-medium text-indigo-700 ring-1 ring-indigo-200/70 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-800">
            <Sparkles className="h-3.5 w-3.5" />
            Live web data · India-focused · AI-matched
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-5xl dark:text-white">
            Opportunity Radar
          </h1>
          <p className="mt-3 text-base text-slate-600 sm:text-lg dark:text-slate-400">
            Live opportunities from 20 trusted sources, matched to you
          </p>
        </section>

        {!mounted ? (
          <section className="mx-auto mt-8 max-w-3xl">
            <div className="h-80 animate-pulse rounded-2xl border border-slate-200/90 bg-white p-5 shadow-sm sm:p-7 dark:border-slate-800 dark:bg-slate-900" />
          </section>
        ) : (
          <>

        {/* Search Form Card */}
        <section className="mx-auto mt-8 max-w-3xl">
          <form
            onSubmit={handleSubmit}
            className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-sm sm:p-7 dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="space-y-5">
              <div>
                <label
                  htmlFor="lookingFor"
                  className="block text-sm font-medium text-slate-800 dark:text-slate-200"
                >
                  What are you looking for?
                </label>
                <input
                  id="lookingFor"
                  type="text"
                  required
                  value={lookingFor}
                  onChange={(e) => setLookingFor(e.target.value)}
                  placeholder='e.g. "paid ML internship, remote, or AI hackathons"'
                  className="mt-1.5 w-full rounded-xl border border-slate-300 bg-slate-50/50 px-4 py-2.5 text-sm text-slate-900 placeholder-slate-400 outline-none transition focus:border-indigo-500 focus:bg-white focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white dark:placeholder-slate-500 dark:focus:border-indigo-400"
                />
              </div>

              <div>
                <label
                  htmlFor="profile"
                  className="block text-sm font-medium text-slate-800 dark:text-slate-200"
                >
                  About you{" "}
                  <span className="font-normal text-slate-500 dark:text-slate-400">
                    (course, year, college/city, skills, interests)
                  </span>
                </label>
                <textarea
                  id="profile"
                  rows={3}
                  value={profile}
                  onChange={(e) => setProfile(e.target.value)}
                  placeholder="e.g. B.Tech CSE 3rd year in Bengaluru. Skills: Python, PyTorch, React. Interested in AI/ML internships and open-source fellowships."
                  className="mt-1.5 w-full rounded-xl border border-slate-300 bg-slate-50/50 px-4 py-2.5 text-sm text-slate-900 placeholder-slate-400 outline-none transition focus:border-indigo-500 focus:bg-white focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white dark:placeholder-slate-500 dark:focus:border-indigo-400"
                />
              </div>

              {/* Category chips */}
              <div>
                <span className="block text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Categories
                </span>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedCategories([])}
                    className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                      selectedCategories.length === 0
                        ? "bg-indigo-600 text-white shadow-sm"
                        : "bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                    }`}
                  >
                    All (AI decides)
                  </button>
                  {ALL_CATEGORIES.map((cat) => {
                    const active = selectedCategories.includes(cat);
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => toggleCategory(cat)}
                        className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                          active
                            ? "bg-indigo-600 text-white shadow-sm"
                            : "bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                        }`}
                      >
                        {cat}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Example buttons */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Try:
                </span>
                {EXAMPLES.map((ex) => (
                  <button
                    key={ex.label}
                    type="button"
                    onClick={() => applyExample(ex)}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-300 dark:hover:border-indigo-700 dark:hover:bg-indigo-950/60 dark:hover:text-indigo-300"
                  >
                    {ex.label}
                  </button>
                ))}
              </div>

              <button
                type="submit"
                disabled={isSearching || !lookingFor.trim()}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-6 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 dark:focus:ring-offset-slate-900"
              >
                {isSearching ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Scanning live opportunities...
                  </>
                ) : (
                  <>
                    <Search className="h-4 w-4" />
                    Find opportunities
                  </>
                )}
              </button>
            </div>
          </form>
        </section>

        {/* Error Banner */}
        {errorMsg && (
          <section className="mx-auto mt-6 max-w-3xl">
            <div className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600 dark:text-rose-400" />
              <div>
                <p className="font-medium">{errorMsg}</p>
              </div>
            </div>
          </section>
        )}

        {/* Live Progress Tracker */}
        {hasSearched && (
          <section className="mx-auto mt-6 max-w-5xl rounded-2xl border border-slate-200/90 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 sm:gap-4">
                {STEP_ORDER.map((step, idx) => {
                  const isDone =
                    currentStep === "done" || currentStepIdx > idx;
                  const isActive =
                    currentStep === step.id && currentStep !== "done";
                  return (
                    <div key={step.id} className="flex items-center gap-2">
                      <div
                        className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold transition ${
                          isDone
                            ? "bg-emerald-600 text-white"
                            : isActive
                              ? "bg-indigo-600 text-white"
                              : "bg-slate-200 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                        }`}
                      >
                        {isDone ? (
                          <Check className="h-3.5 w-3.5" />
                        ) : isActive ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          idx + 1
                        )}
                      </div>
                      <span
                        className={`text-xs font-medium sm:text-sm ${
                          isDone || isActive
                            ? "text-slate-900 dark:text-white"
                            : "text-slate-400 dark:text-slate-500"
                        }`}
                      >
                        {step.label}
                      </span>
                      {idx < STEP_ORDER.length - 1 && (
                        <span className="hidden text-slate-300 sm:inline dark:text-slate-700">
                          →
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
              {stepMessage && (
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  {stepMessage}
                </span>
              )}
            </div>

            {/* Extracted Keywords */}
            {understood && understood.keywords.length > 0 && (
              <div className="mt-4 border-t border-slate-100 pt-4 dark:border-slate-800">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    Understood keywords:
                  </span>
                  {understood.keywords.map((kw) => (
                    <span
                      key={kw}
                      className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-700 ring-1 ring-indigo-200/70 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-800"
                    >
                      {kw}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Reading Pages Pills */}
            {pagePills.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {pagePills.map((p) => {
                  const dotClass =
                    p.status === "ok"
                      ? "bg-emerald-500"
                      : p.status === "thin"
                        ? "bg-amber-500"
                        : p.status === "failed"
                          ? "bg-rose-500"
                          : "bg-indigo-500 animate-pulse";
                  return (
                    <span
                      key={p.url}
                      title={p.url}
                      className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300"
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${dotClass}`} />
                      {p.label}
                    </span>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Results Section */}
        {hasSearched && !isSearching && !errorMsg && (
          <section className="mx-auto mt-8 max-w-5xl">
            {/* Filters Bar */}
            <div className="flex flex-col gap-3 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between dark:border-slate-800 dark:bg-slate-900">
              <div className="flex flex-wrap items-center gap-1.5">
                <Filter className="mr-1 h-4 w-4 text-slate-400" />
                {(
                  [
                    "All",
                    "Internship",
                    "Hackathon",
                    "Competition",
                    "Scholarship",
                    "Fellowship",
                    "Open Source",
                  ] as const
                ).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTypeFilter(t)}
                    className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                      typeFilter === t
                        ? "bg-indigo-600 text-white"
                        : "bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={closingSoonOnly}
                    onChange={(e) => setClosingSoonOnly(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  Closing soon (14d)
                </label>

                <select
                  value={sortBy}
                  onChange={(e) =>
                    setSortBy(e.target.value as "fit" | "deadline")
                  }
                  className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  <option value="fit">Sort: Best match</option>
                  <option value="deadline">Sort: Nearest deadline</option>
                </select>
              </div>
            </div>

            {stats && (
              <p className="mt-3 px-1 text-xs text-slate-500 dark:text-slate-400">
                Showing {filteredOpportunities.length} of{" "}
                {opportunities.length} live opportunities
                {stats.droppedExpired > 0
                  ? ` (${stats.droppedExpired} expired items filtered out)`
                  : ""}
                .
              </p>
            )}

            {/* Empty State */}
            {filteredOpportunities.length === 0 ? (
              <div className="mt-6 rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
                <Radar className="mx-auto h-10 w-10 text-slate-400" />
                <h3 className="mt-3 text-base font-semibold text-slate-900 dark:text-white">
                  No currently open opportunities matched
                </h3>
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                  Try broadening your keywords, switching category chips to
                  &ldquo;All&rdquo;, or turning off the &ldquo;Closing
                  soon&rdquo; filter.
                </p>
              </div>
            ) : (
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                {filteredOpportunities.map((opp, idx) => {
                  const dLeft = daysUntil(opp.deadline_iso);
                  const isUrgent = dLeft !== null && dLeft >= 0 && dLeft <= 7;

                  return (
                    <article
                      key={`${opp.link}-${idx}`}
                      className="flex flex-col justify-between rounded-2xl border border-slate-200/90 bg-white p-5 shadow-sm transition hover:border-indigo-200 hover:shadow-md dark:border-slate-800 dark:bg-slate-900 dark:hover:border-indigo-800"
                    >
                      <div>
                        {/* Header row: Type badge + Fit circle */}
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ${TYPE_BADGE_COLORS[opp.type]}`}
                            >
                              {opp.type}
                            </span>
                            <span className="text-xs text-slate-500 dark:text-slate-400">
                              via {opp.source_name}
                            </span>
                          </div>

                          <div
                            title={`Fit score: ${opp.fit_score}/10`}
                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 text-xs font-bold ${fitCircleClasses(opp.fit_score)}`}
                          >
                            {opp.fit_score}
                          </div>
                        </div>

                        <h2 className="mt-3 text-base font-semibold leading-snug text-slate-900 dark:text-white">
                          {opp.title}
                        </h2>
                        <p className="mt-0.5 text-sm font-medium text-slate-600 dark:text-slate-300">
                          {opp.organization}
                        </p>

                        {/* Metadata */}
                        <div className="mt-3 space-y-1.5 text-xs text-slate-600 dark:text-slate-400">
                          <div className="flex items-center gap-2">
                            <MapPin className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                            <span>
                              {opp.mode} · {opp.location}
                            </span>
                          </div>

                          <div className="flex items-center gap-2">
                            {isUrgent ? (
                              <Clock className="h-3.5 w-3.5 shrink-0 text-rose-500" />
                            ) : (
                              <Calendar className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                            )}
                            {opp.deadline_iso ? (
                              <span
                                className={
                                  isUrgent
                                    ? "font-semibold text-rose-600 dark:text-rose-400"
                                    : ""
                                }
                              >
                                Deadline: {opp.deadline_text} (
                                {opp.deadline_iso})
                                {isUrgent && dLeft === 0
                                  ? " · Closes today"
                                  : isUrgent
                                    ? ` · ${dLeft}d left`
                                    : ""}
                              </span>
                            ) : (
                              <span className="text-slate-400 dark:text-slate-500">
                                Deadline not listed - check link
                              </span>
                            )}
                          </div>

                          {opp.stipend_or_prize && (
                            <div className="flex items-center gap-2">
                              <Wallet className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                              <span className="font-medium text-slate-700 dark:text-slate-300">
                                {opp.stipend_or_prize}
                              </span>
                            </div>
                          )}
                        </div>

                        <p className="mt-3 text-xs text-slate-600 dark:text-slate-400">
                          <span className="font-medium text-slate-700 dark:text-slate-300">
                            Eligibility:
                          </span>{" "}
                          {opp.eligibility}
                        </p>

                        <p className="mt-2.5 text-xs italic text-slate-700 dark:text-slate-300">
                          &ldquo;{opp.why_it_fits}&rdquo;
                        </p>

                        {opp.keyword_matches.length > 0 && (
                          <div className="mt-3 flex flex-wrap gap-1.5">
                            {opp.keyword_matches.slice(0, 5).map((kw) => (
                              <span
                                key={kw}
                                className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                              >
                                {kw}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="mt-4 border-t border-slate-100 pt-3 dark:border-slate-800">
                        <a
                          href={opp.link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-indigo-50 px-4 py-2 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100 dark:bg-indigo-950/60 dark:text-indigo-300 dark:hover:bg-indigo-900/60"
                        >
                          Apply / View
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        </a>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Collapsible Sources Panel */}
        <section className="mx-auto mt-10 max-w-5xl">
          <div className="rounded-2xl border border-slate-200/90 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <button
              type="button"
              onClick={() => setSourcesOpen((o) => !o)}
              className="flex w-full items-center justify-between px-5 py-4 text-left"
            >
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Sources ({TRUSTED_SOURCES.length})
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Status of all 20 trusted Indian &amp; global opportunity
                  portals
                </p>
              </div>
              {sourcesOpen ? (
                <ChevronUp className="h-4 w-4 text-slate-500" />
              ) : (
                <ChevronDown className="h-4 w-4 text-slate-500" />
              )}
            </button>

            {sourcesOpen && (
              <div className="border-t border-slate-100 px-5 py-4 dark:border-slate-800">
                <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {sourcesReport.map((src) => {
                    const dotColor =
                      src.status === "ok"
                        ? "bg-emerald-500"
                        : src.status === "thin"
                          ? "bg-amber-500"
                          : src.status === "failed"
                            ? "bg-rose-500"
                            : "bg-slate-300 dark:bg-slate-600";
                    return (
                      <a
                        key={src.name}
                        href={src.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2.5 text-xs transition hover:border-indigo-200 dark:border-slate-800 dark:bg-slate-950/60 dark:hover:border-indigo-800"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span
                            className={`h-2.5 w-2.5 shrink-0 rounded-full ${dotColor}`}
                            title={src.status}
                          />
                          <div className="min-w-0">
                            <p className="truncate font-medium text-slate-800 dark:text-slate-200">
                              {src.name}
                            </p>
                            <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                              {src.category}
                              {src.jsHeavy ? " · JS-heavy" : ""}
                            </p>
                          </div>
                        </div>
                        <div className="ml-2 flex shrink-0 items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                          {src.opportunitiesCount > 0 && (
                            <span className="rounded-full bg-indigo-50 px-2 py-0.5 font-semibold text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
                              {src.opportunitiesCount}
                            </span>
                          )}
                          <ExternalLink className="h-3 w-3" />
                        </div>
                      </a>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </section>
          </>
        )}
      </main>
    </div>
  );
}
