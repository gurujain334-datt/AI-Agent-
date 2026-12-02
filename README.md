# Opportunity Radar

**Live opportunities from 20 trusted sources, matched to you.**

Opportunity Radar helps Indian college students discover **currently open** internships, hackathons, competitions, scholarships, fellowships, and open-source programs that match their profile using live web search and page extraction powered by **TinyFish** and **Google Gemini**.

## What It Does

1. **Understands your profile** — Extracts your target categories, keywords, skills, academic level, and location preferences, and generates targeted search queries.
2. **Gathers live data** — Runs parallel TinyFish Search queries (geo-targeted to India) alongside direct fetches of curated trusted listing pages.
3. **Triages & reads pages** — Filters out listicles, blog posts, and expired recaps, then fetches live opportunity pages (with a 30-minute in-memory cache).
4. **Extracts & matches** — Uses Gemini to extract only open/upcoming opportunities with verbatim deadline evidence and scores each match against your profile.
5. **Validates & ranks** — Deterministically drops expired deadlines, deduplicates, and ranks results by fit score and nearest deadline, streaming progress to the UI via Server-Sent Events (SSE).

## Setup in 4 Steps

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Add your API keys to `.env.local`:**
   Copy `.env.example` to `.env.local` (or edit `.env.local`) and fill in:
   ```env
   TINYFISH_API_KEY=your_tinyfish_api_key_here
   OPENROUTER_API_KEY=your_openrouter_api_key_here
   OPENROUTER_MODEL=openrouter/free
   ```
   *(Alternatively, you can set `GEMINI_API_KEY` and `GEMINI_MODEL=gemini-3.5-flash-lite` if using Google Gemini directly.)*

3. **Test the 20 trusted sources:**
   ```bash
   npm run test:sources
   ```
   This fetches all 20 source URLs with TinyFish Fetch and prints a table showing status (`ok`, `thin`, or `failed`), character count, and a 120-character text preview.

4. **Start the development server:**
   ```bash
   npm run dev
   ```
   Open [http://localhost:3000](http://localhost:3000) in your browser.

## How to Add or Remove Sources

All 20 trusted sources live in [`config/sources.ts`](./config/sources.ts). Each entry has:

```ts
{
  name: "Devfolio",
  url: "https://devfolio.co/hackathons",
  domain: "devfolio.co",
  category: "Hackathons", // Internships | Hackathons | Competitions | Scholarships | Fellowships | Open Source
  jsHeavy: false,
}
```

To add a source, append a new object to `TRUSTED_SOURCES`. To remove one, delete its entry from the array.

> **Note on `jsHeavy` sources:** Sources marked `jsHeavy: true` (such as Hack2skill, DoraHacks, Unstop, Kaggle, and Buddy4Study) render much of their listing content client-side and may return thin text with TinyFish Fetch. They are flagged in the config and UI as candidates for the **TinyFish Agent API** in a future version.
