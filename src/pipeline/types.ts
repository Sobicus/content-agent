import { z } from "zod";

/** Stage outputs. The model returns them as JSON; these schemas validate what comes back. */

export const briefSchema = z.object({
  topic: z.string().min(3),
  skill: z.string().min(1),
  audience: z.string().default(""),
  angle: z.string().default(""),
  keyQuestions: z.array(z.string()).default([]),
  /** Facts from the author's own experience, as given by the user. Never invented. */
  personalNotes: z.string().default(""),
  /** 0-3 questions to the author when the topic is too thin. */
  questions: z.array(z.string()).max(3).default([]),
  /** Set when the topic is outside the persona's pillars or in the off-limits list. */
  offTopicWarning: z.string().nullable().default(null),
});
export type Brief = z.infer<typeof briefSchema>;

export const sourceSchema = z.object({
  id: z.string().regex(/^S\d+$/),
  url: z.url(),
  title: z.string().default(""),
  /** What this source says that matters for the post. */
  notes: z.string().default(""),
});
export type ResearchSource = z.infer<typeof sourceSchema> & { tier: 1 | 2 | 3 };

export const findingSchema = z.object({
  claim: z.string().min(3),
  sourceIds: z.array(z.string()).default([]),
});
export type Finding = z.infer<typeof findingSchema>;

export const researchSchema = z.object({
  summary: z.string().default(""),
  sources: z.array(sourceSchema).default([]),
  findings: z.array(findingSchema).default([]),
  /** What could not be confirmed. The writer must not state these as facts. */
  gaps: z.array(z.string()).default([]),
});
export interface Research {
  summary: string;
  sources: ResearchSource[];
  findings: Finding[];
  gaps: string[];
}

export const planSchema = z.object({
  hook: z.string().min(3),
  angle: z.string().default(""),
  points: z.array(z.string()).min(1),
  takeaway: z.string().default(""),
  hashtags: z.array(z.string()).default([]),
});
export type Plan = z.infer<typeof planSchema>;

export const CLAIM_STATUSES = ["supported", "partly", "unsupported", "contradicted", "opinion", "personal"] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export const claimCheckSchema = z.object({
  claim: z.string().min(1),
  status: z.enum(CLAIM_STATUSES),
  sourceIds: z.array(z.string()).default([]),
  note: z.string().default(""),
});
export type ClaimCheck = z.infer<typeof claimCheckSchema>;

export const factCheckSchema = z.object({
  claims: z.array(claimCheckSchema),
  /** The post after removing or softening what could not be verified. */
  post: z.string().min(1),
  changes: z.array(z.string()).default([]),
});
export type FactCheck = z.infer<typeof factCheckSchema>;

export interface CheckResult {
  id: string;
  ok: boolean;
  severity: "error" | "warning";
  message: string;
}
