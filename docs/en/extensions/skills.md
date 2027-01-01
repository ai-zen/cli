# Skills

Skills give the Agent on-demand instructions: project conventions, procedures, checklists or document templates. A skill does not take a tool slot: one line of summary per skill appears in the parameter description of the `load_skill` tool, and the full text is read only when the model calls `load_skill`, so only the skills actually used enter the context.

## Where skills live

A skill is a directory named after its id containing a `SKILL.md`. The host looks in the following directories in order, and a nearer layer wins on the same id:

1. `<project>/.ai-zen/skills`
2. `<project>/.agents/skills`
3. `<data root>/v2/skills`
4. `~/.agents/skills`

`<data root>` defaults to `~/.ai-zen` and can be changed with the `AI_ZEN_DIR` environment variable; `~/.agents/skills` applies to all projects.

## File format

`SKILL.md` starts with frontmatter between two `---` lines, followed by arbitrary Markdown:

```markdown
---
name: commit-style
description: How commit messages are written in this project
---

# Commit messages

Write the subject in the imperative mood, at most 72 characters, then one blank line.
```

| Field | Requirement |
|---|---|
| `name` | Required; the skill id, lowercase letters, digits and hyphens only, at most 64 characters, must equal the directory name |
| `description` | Required; a one-line summary, at most 1024 characters; shown in `load_skill`'s parameter description |
| `license`, `compatibility` | Optional |
| `metadata` | Optional; lines of two-space indented `key: value` under `metadata:` |

When `name` is missing, does not match the directory name, or `description` is missing or too long, the host logs a warning; the skill still loads as long as `name` exists.

Extra reference files can live in the skill directory. `load_skill` returns the directory path and its file list next to the body, and the Agent can read the files it needs by path.

## The official skill `ai-zen`

At host start the host writes an official skill into `<data root>/v2/skills/ai-zen/`: a `SKILL.md` and several reference files explaining how to change this runtime's settings, assistant definitions, skills, user tools, MCP servers, user plugins, scheduled tasks and session collaboration, so an Agent can load it and extend itself.

- When the directory already exists the host leaves its contents untouched: you may edit or delete it; after deletion the next host start writes it again.
- A project-level skill with the same id (`.ai-zen/skills/ai-zen` or `.agents/skills/ai-zen`) takes precedence over the official one.
- In a conversation you can ask the Agent to load it, for example "load the ai-zen skill and add a tool for me".

## Handoff template

A handoff looks for a skill with the id `handoff` and uses its body as the handoff document template, falling back to the built-in template when there is none. The lookup bypasses skill permissions, so restricting skills does not affect the handoff template.

## Permissions and refreshing

- The `permissions.skills` list on the assistant definition decides which skills appear in `load_skill`'s description and candidates; excluded skills cannot be loaded.
- After adding or editing a skill, the host re-scans before every request (the default `autoRefreshTools` is `inner-loop-start`), or run `/reload` to apply it at once. See [Extensions](index.md).
