import type { Category } from "@/config/sources";

export type OpportunityType =
  | "Internship"
  | "Hackathon"
  | "Competition"
  | "Scholarship"
  | "Fellowship"
  | "Open Source";

export type OpportunityMode =
  | "Online"
  | "In-person"
  | "Hybrid"
  | "Remote"
  | "Unknown";

export interface UnderstandResult {
  categories: Category[];
  keywords: string[];
  skills: string[];
  level: string;
  location_preference: string;
  search_queries: string[];
}

export interface Opportunity {
  title: string;
  organization: string;
  type: OpportunityType;
  mode: OpportunityMode;
  location: string;
  deadline_text: string;
  deadline_iso: string | null;
  eligibility: string;
  stipend_or_prize: string | null;
  link: string;
  evidence: string;
  keyword_matches: string[];
  fit_score: number;
  why_it_fits: string;
  source_name: string;
}

export type SourceFetchStatus = "ok" | "thin" | "failed" | "unused";

export interface SourceReport {
  name: string;
  url: string;
  domain: string;
  category: Category;
  jsHeavy: boolean;
  status: SourceFetchStatus;
  opportunitiesCount: number;
}

export type RadarStepId =
  | "understanding"
  | "searching"
  | "reading"
  | "matching"
  | "done";

export type RadarSseEvent =
  | { type: "step"; step: RadarStepId; message: string }
  | { type: "understood"; data: UnderstandResult }
  | {
      type: "reading_page";
      url: string;
      label: string;
      status: "fetching" | "ok" | "thin" | "failed";
      chars?: number;
    }
  | {
      type: "results";
      opportunities: Opportunity[];
      sources: SourceReport[];
      stats: {
        totalExtracted: number;
        droppedExpired: number;
        totalReturned: number;
      };
    }
  | { type: "error"; message: string; code?: number };
