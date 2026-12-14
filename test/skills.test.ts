import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUILTIN_SKILLS_DIR } from "../src/core/assets.js";
import { getSkill, loadSkills, parseSkill, skillMenu } from "../src/core/skills.js";
import { tempDir, writeFiles } from "./helpers.js";

describe("skills", () => {
  it("ships the six built-in formats", () => {
    const skills = loadSkills(BUILTIN_SKILLS_DIR);
    expect([...skills.keys()].sort()).toEqual([
      "architecture-breakdown",
      "how-to",
      "lessons-learned",
      "myth-vs-reality",
      "pitfalls",
      "war-story",
    ]);
    for (const skill of skills.values()) {
      expect(skill.description.length).toBeGreaterThan(20);
      expect(skill.checklist.length).toBeGreaterThanOrEqual(4);
      expect(skill.hook).not.toBe("");
      expect(skill.length.max).toBeLessThanOrEqual(3000);
      expect(skill.guide).toContain("Structure");
    }
  });

  it("lets persona skills add and override", () => {
    const dir = tempDir();
    writeFiles(dir, {
      "how-to.md": "---\nname: how-to\ndescription: My own how-to format\n---\nShort.",
      "tool-review.md": "---\nname: tool-review\ndescription: Review a tool\nlength: { min: 500, max: 1500 }\n---\nGuide",
      "_README.md": "ignored",
    });
    const skills = loadSkills(BUILTIN_SKILLS_DIR, dir);
    expect(getSkill(skills, "how-to")).toMatchObject({ source: "persona", description: "My own how-to format" });
    expect(getSkill(skills, "tool-review").length).toEqual({ min: 500, max: 1500 });
    expect(skills.size).toBe(7);
    expect(skillMenu(skills)).toContain("- tool-review: Review a tool");
  });

  it("validates frontmatter with a useful message", () => {
    expect(() => parseSkill("---\nname: Bad Name\n---\n", "x.md", "persona")).toThrow(/x\.md: name/);
    expect(() => parseSkill("---\nname: ok\ndescription: d\nlength: {min: 10, max: 5}\n---\n", "y.md", "persona")).toThrow(/length\.min/);
  });

  it("names available skills on a miss", () => {
    expect(() => getSkill(loadSkills(join(tempDir(), "none")), "x")).toThrow(/Unknown skill "x"/);
  });
});
