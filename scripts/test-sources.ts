import dotenv from "dotenv";
import path from "path";
import { TRUSTED_SOURCES } from "../config/sources";
import { fetchTinyFishUrls } from "../lib/tinyfish";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
dotenv.config({ path: path.resolve(process.cwd(), ".env") });

async function main() {
  if (!process.env.TINYFISH_API_KEY?.trim()) {
    console.error(
      "Missing TINYFISH_API_KEY. Add it to .env.local and try again."
    );
    process.exit(1);
  }

  console.log(
    `Testing ${TRUSTED_SOURCES.length} trusted sources with TinyFish Fetch...\n`
  );

  const urls = TRUSTED_SOURCES.map((s) => s.url);
  const { results, failed } = await fetchTinyFishUrls(urls);

  const rows = TRUSTED_SOURCES.map((source) => {
    const item = results.get(source.url);
    const text = item?.text ?? "";
    const chars = text.length;
    let status: string;
    if (failed.has(source.url) || !item) {
      status = "failed";
    } else if (chars >= 500) {
      status = "ok";
    } else {
      status = "thin";
    }

    const preview = text
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);

    return {
      Name: source.name,
      JS: source.jsHeavy ? "yes" : "no",
      Status: status,
      Chars: chars,
      Preview: preview || "(empty)",
    };
  });

  console.table(rows);
}

main().catch((err) => {
  console.error("Test script failed:", err);
  process.exit(1);
});
