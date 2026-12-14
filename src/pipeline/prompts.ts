import type { Channel } from "../core/channels.js";
import type { Example, Language, Persona } from "../core/persona.js";
import type { Skill } from "../core/skills.js";
import type { Stage } from "../core/config.js";
import type { Brief, ClaimCheck, Plan, Research } from "./types.js";

/**
 * Every prompt is built here, from the user's files. Nothing about any particular person
 * or technology is hard-coded: the persona, skill and channel files carry all of it.
 * The "[stage:x]" marker on the first line only labels the prompt (logs, tests).
 */

const LANGUAGE_NAMES: Record<Language, string> = { en: "English", ru: "Russian" };

export function languageName(language: Language): string {
  return LANGUAGE_NAMES[language];
}

function section(title: string, body: string): string {
  return body.trim() ? `## ${title}\n${body.trim()}` : "";
}

function join(...parts: string[]): string {
  return parts.filter(Boolean).join("\n\n");
}

const HONESTY = `Ground rules:
- Never invent facts, numbers, versions, quotes, benchmarks, incidents or personal experience.
- Personal experience comes only from the author's profile and the brief's personal notes.
- Technical claims must be backed by the research sources. If something is uncertain, leave it out or say it plainly.`;

export function authorContext(persona: Persona): string {
  return join(section("About the author (profile.md)", persona.profile), section("Sources the author trusts (sources.md)", persona.sources.text));
}

export function styleContext(persona: Persona, language: Language): string {
  const meta = persona.style.meta;
  return join(
    section("Author's voice (style.md)", persona.style.text),
    section(
      "Style settings",
      [
        `- Write in ${languageName(language)}.`,
        `- Emoji: ${meta.emoji === "none" ? "do not use emoji" : meta.emoji === "few" ? "at most 1-2, only if they add meaning" : "allowed"}.`,
        `- Hashtags: ${meta.hashtags.min}-${meta.hashtags.max}, on the last line.`,
        meta.bannedPhrases.length ? `- Never use: ${meta.bannedPhrases.map((p) => `"${p}"`).join(", ")}.` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    ),
  );
}

export function skillContext(skill: Skill): string {
  return section(
    `Post format: ${skill.title}`,
    join(
      skill.description,
      `Length: ${skill.length.min}-${skill.length.max} characters.`,
      skill.hook ? `Hook: ${skill.hook}` : "",
      skill.checklist.length ? `Checklist:\n${skill.checklist.map((c) => `- ${c}`).join("\n")}` : "",
      skill.guide,
    ),
  );
}

export function channelContext(channel: Channel): string {
  return section(`Channel: ${channel.title} (max ${channel.maxLength} characters)`, channel.rules);
}

export function examplesContext(examples: Example[]): string {
  if (!examples.length) return "";
  const body = examples.map((e, i) => `<example ${i + 1}: ${e.title}>\n${e.text}\n</example>`).join("\n\n");
  return section(
    "The author's real posts (match this voice: rhythm, sentence length, word choice; do not copy content)",
    body,
  );
}

export function researchContext(research: Research): string {
  const sources = research.sources.map((s) => `[${s.id}] (tier ${s.tier}) ${s.title} - ${s.url}${s.notes ? `\n    ${s.notes}` : ""}`).join("\n");
  const findings = research.findings.map((f) => `- ${f.claim} [${f.sourceIds.join(", ") || "no source"}]`).join("\n");
  return join(
    section("Research summary", research.summary),
    section("Sources", sources),
    section("Verified findings", findings),
    section("Could not be confirmed (do not state as fact)", research.gaps.map((g) => `- ${g}`).join("\n")),
  );
}

export function briefContext(brief: Brief): string {
  return section(
    "Brief",
    [
      `Topic: ${brief.topic}`,
      brief.audience && `Audience: ${brief.audience}`,
      brief.angle && `Angle: ${brief.angle}`,
      brief.keyQuestions.length ? `Questions the post answers:\n${brief.keyQuestions.map((q) => `- ${q}`).join("\n")}` : "",
      brief.personalNotes && `Author's own experience (may be used as personal story):\n${brief.personalNotes}`,
    ]
      .filter(Boolean)
      .join("\n"),
  );
}

export function planContext(plan: Plan): string {
  return section(
    "Plan",
    [
      `Hook: ${plan.hook}`,
      plan.angle && `Angle: ${plan.angle}`,
      `Points:\n${plan.points.map((p, i) => `${i + 1}. ${p}`).join("\n")}`,
      plan.takeaway && `Takeaway: ${plan.takeaway}`,
      plan.hashtags.length ? `Hashtags: ${plan.hashtags.join(" ")}` : "",
    ]
      .filter(Boolean)
      .join("\n"),
  );
}

function header(stage: Stage, role: string): string {
  return `[stage:${stage}]\nYou are ${role} for a professional who publishes on social media under their own name.`;
}

// ---------------------------------------------------------------- brief

export interface BriefPromptInput {
  topic: string;
  skillMenu: string;
  forcedSkill?: string;
  angle?: string;
  answers?: Array<{ question: string; answer: string }>;
}

export function briefPrompts(persona: Persona, input: BriefPromptInput): { system: string; prompt: string } {
  const system = join(
    header("brief", "an editor who turns a raw topic into a clear brief"),
    authorContext(persona),
    `Your job:
- Pick the best post format for the topic${input.forcedSkill ? ` (the author already chose "${input.forcedSkill}"; keep it)` : ""}.
- Define the audience and the angle that suits this author's experience and goals.
- List 2-5 questions the post must answer.
- Copy any personal experience the author gave into personalNotes, word for word. Do not add any.
- If the topic is too thin to write a good post (for example a war story without the story, or a single word), ask 1-3 short questions. Otherwise ask none.
- If the topic is outside the author's content pillars or in their off-limits list, say so in offTopicWarning; otherwise null.`,
    section("Available post formats", input.skillMenu),
    `Answer with one JSON object in a \`\`\`json block:
{"topic": string, "skill": string, "audience": string, "angle": string, "keyQuestions": string[], "personalNotes": string, "questions": string[], "offTopicWarning": string | null}`,
  );
  const prompt = join(
    `Topic from the author: ${input.topic}`,
    input.angle ? `Author's angle or experience: ${input.angle}` : "",
    input.answers?.length ? `Answers to your earlier questions:\n${input.answers.map((a) => `Q: ${a.question}\nA: ${a.answer}`).join("\n")}\nDo not ask again; questions must be [].` : "",
  );
  return { system, prompt };
}

// ---------------------------------------------------------------- research

export function researchPrompts(persona: Persona, brief: Brief, skill: Skill): { system: string; prompt: string } {
  const system = join(
    header("research", "a careful technical researcher"),
    section("Sources the author trusts (sources.md)", persona.sources.text),
    `How to research:
1. Search trusted sources first (web_search with scope "trusted"). Official documentation, specifications, RFCs and posts by the authors of a technology beat everything else.
2. Open the most relevant pages with web_fetch and read the exact wording: versions, defaults, limits, guarantees.
3. Use scope "any" only for what trusted sources do not cover, and prefer well-known engineering blogs.
4. Stop when every question in the brief is covered by at least one solid source, or after a reasonable effort. 4-8 sources are usually enough.
5. Record only what the sources actually say. Note what you could not confirm under gaps.
Search queries in English work best, whatever language the post is in.`,
    `Final answer: one JSON object in a \`\`\`json block:
{"summary": string, "sources": [{"id": "S1", "url": string, "title": string, "notes": string}], "findings": [{"claim": string, "sourceIds": ["S1"]}], "gaps": string[]}
Each finding is one checkable statement. Use only URLs you actually opened or saw in search results.`,
  );
  const prompt = join(briefContext(brief), `Post format: ${skill.title} - ${skill.description}`, "Research this now.");
  return { system, prompt };
}

// ---------------------------------------------------------------- plan

export function planPrompts(persona: Persona, brief: Brief, research: Research, skill: Skill, channel: Channel, language: Language): { system: string; prompt: string } {
  const system = join(
    header("plan", "a senior content strategist"),
    authorContext(persona),
    skillContext(skill),
    channelContext(channel),
    HONESTY,
    `Plan the post in ${languageName(language)}: the hook (exact first line), the angle, 3-7 points in order, the takeaway and hashtags.
Every point must be backed by a finding or by the author's personal notes.
Answer with one JSON object in a \`\`\`json block:
{"hook": string, "angle": string, "points": string[], "takeaway": string, "hashtags": string[]}`,
  );
  return { system, prompt: join(briefContext(brief), researchContext(research)) };
}

// ---------------------------------------------------------------- write

export interface WriteInput {
  brief: Brief;
  research: Research;
  plan: Plan;
  examples: Example[];
  /** For revisions: the current post and what to change. */
  revision?: { post: string; instruction: string };
}

export function writePrompts(persona: Persona, skill: Skill, channel: Channel, language: Language, input: WriteInput): { system: string; prompt: string } {
  const system = join(
    header("write", "the ghostwriter. You write exactly like the author"),
    authorContext(persona),
    styleContext(persona, language),
    examplesContext(input.examples),
    skillContext(skill),
    channelContext(channel),
    HONESTY,
    `Write for a practising engineer: simple words, short sentences, concrete examples, no filler, no corporate tone.
It must read as written by the author, not by an AI.
Put the finished post between <post> and </post>. Nothing else is published.`,
  );
  const prompt = input.revision
    ? join(
        briefContext(input.brief),
        researchContext(input.research),
        section("Current post", input.revision.post),
        section("Author's change request", input.revision.instruction),
        "Rewrite the post to apply the request. Keep everything else that works. Same rules as before.",
      )
    : join(briefContext(input.brief), researchContext(input.research), planContext(input.plan), "Write the post now.");
  return { system, prompt };
}

// ---------------------------------------------------------------- fact-check

export function factCheckPrompts(persona: Persona, post: string, research: Research, brief: Brief): { system: string; prompt: string } {
  const system = join(
    header("factcheck", "a strict technical fact-checker"),
    section("Sources the author trusts (sources.md)", persona.sources.text),
    `Check the post claim by claim.
1. List every technical statement that could be true or false: behaviour, defaults, limits, versions, numbers, guarantees, comparisons, history.
2. Match each to the research sources. If a source is missing or vague, you may use web_fetch on a source URL or web_search to verify.
3. Status for each claim:
   - supported: a source says it
   - partly: true with a caveat the post does not mention
   - unsupported: no source found
   - contradicted: a source says otherwise
   - opinion: clearly the author's view, phrased as one
   - personal: the author's own experience from the brief's personal notes
4. Fix the post: remove or rephrase unsupported and contradicted claims, add missing caveats for "partly". Do not change anything else: keep voice, structure and length.
Then re-check your fixed post: the claims list must describe the FIXED post, so it should contain no unsupported or contradicted claims unless they truly could not be removed.`,
    `Answer with one JSON object in a \`\`\`json block:
{"claims": [{"claim": string, "status": "supported"|"partly"|"unsupported"|"contradicted"|"opinion"|"personal", "sourceIds": ["S1"], "note": string}], "post": string, "changes": string[]}
"post" is the full fixed post as plain text. Use the existing source ids; for a new source you opened, add its URL in the note.`,
  );
  const prompt = join(section("Brief personal notes", brief.personalNotes || "(none)"), researchContext(research), section("Post to check", post));
  return { system, prompt };
}

// ---------------------------------------------------------------- edit

export function editPrompts(
  persona: Persona,
  skill: Skill,
  channel: Channel,
  language: Language,
  post: string,
  problems: string[],
  claims: ClaimCheck[],
): { system: string; prompt: string } {
  const system = join(
    header("edit", "the final line editor"),
    styleContext(persona, language),
    skillContext(skill),
    channelContext(channel),
    `Polish the post without changing its facts:
- Fix every listed problem.
- Go through the format checklist and the author's style.
- Make the hook work in the first line. Cut filler words, AI-sounding phrases, hedging chains and repetition.
- Check readability on a phone: short paragraphs, blank lines between them.
- Do not add new technical claims. Do not remove the caveats added by the fact-check.
Put the final post between <post> and </post>, then one line per change after it.`,
  );
  const prompt = join(
    section("Problems found by automatic checks", problems.length ? problems.map((p) => `- ${p}`).join("\n") : "(none)"),
    section("Fact-check result (keep these facts as they are)", claims.map((c) => `- [${c.status}] ${c.claim}`).join("\n")),
    section("Post", post),
  );
  return { system, prompt };
}

// ---------------------------------------------------------------- style learn

export function styleLearnPrompts(profile: string, examples: Example[], currentStyle: string): { system: string; prompt: string } {
  const system = join(
    header("style", "a linguist who describes a writer's voice so another writer can imitate it"),
    `Read the author's posts and write their style guide (style.md).
Describe what is actually in the posts, with short quotes as evidence. Do not describe an ideal; describe this author.
Cover: voice and tone, how posts open (hooks), structure and paragraph length, typical length in characters, sentence rhythm,
favourite words and phrases, words they never use, emoji and hashtag habits, how they end posts, how they show code, language(s).
Output the complete file between <style> and </style>. Start it with YAML frontmatter exactly in this shape (fill in values from the posts):
---
language: en            # en | ru | both
emoji: few              # none | few | many
hashtags:
  min: 0
  max: 5
defaultChannel: linkedin
bannedPhrases:
  - "..."
---
Then the guide in Markdown with sections: Voice, Hooks, Structure, Length, Words, Endings, Code.`,
  );
  const prompt = join(
    section("Author profile", profile || "(empty)"),
    section("Current style.md (keep useful manual notes from it)", currentStyle || "(empty)"),
    section("Posts", examples.map((e, i) => `<post ${i + 1}: ${e.title}>\n${e.text}\n</post>`).join("\n\n")),
  );
  return { system, prompt };
}
