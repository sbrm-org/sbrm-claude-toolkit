---
title: SBRM Claude Toolkit
short-title: SBRM Claude Toolkit README
description: Distributable Claude Code plugin of skills and commands for SBRM staff
updated: 2026-10-07
status: active
---

# SBRM Claude Toolkit
A Claude Code plugin for Santa Barbara Rescue Mission staff. It bundles the skills and slash commands we use for writing, analysis, reporting, and AI-quality discipline, sanitized for general use.
## What's included
### Skills
| Skill | What it does |
|---|---|
| humanizer | Removes signs of AI-generated writing (67 documented patterns) so text reads as natural and human-written |
| nonprofit-ops-coach | Evidence-based operations guidance for anyone on the operations team in a nonprofit shelter + residential treatment context ($5M budget, ~200 daily census): board briefs, cash forecasts, rubrics, policies |
| markdown-linter | Validates and auto-fixes markdown formatting (spacing, tables, headings, syntax); includes runnable scripts |
| coding-protocols | Coding discipline: red-green TDD, plan-before-code, root-cause debugging, no placeholders, verify before claiming done |
| anthropic-docs | Finds the right page in Anthropic's official documentation: plans, seats, billing, usage limits, Projects, org administration and SSO (Help Center), data training and retention (Privacy Center), legal/status/pricing, plus the Claude API and Claude Code developer docs |
| non-coding-protocols | 4-phase workflow (Scope, Execute, Review, Deliver) for substantial non-coding tasks, with planning briefs and self-review |
| sbrm-notion | Map and conventions for the SBRM Notion workspace: what lives in each database, naming/status conventions, and safe-editing rules for the Notion connector |
| documenso | Using SBRM's self-hosted e-signature service at sign.sbrmapps.com: getting access, creating your own API key, and driving documents through the API (upload a PDF, place fields, send for signing, download the signed file and certificate) |
| bookstack | Using the SBRM Wiki (BookStack at wiki.sbrmapps.com) with an AI agent: how Departments, Notebooks, Sections and Pages map to the API, creating your own API token for your agent, reading/searching/creating/updating pages through the REST API, and the house rules that keep the wiki tidy |
| sbrmapps-operator | For approved platform operators only: operating SBRM's self-hosted app platform (Cloudron at my.sbrmapps.com) with an AI agent. Creating your own API token, the rules for adding to the platform, the install checklist, and verification. Rules and live facts are read from the restricted Platform Ops book on the SBRM Wiki |
| sbrmapps-platform | For any staff member's agent: SBRM runs its own SSO-gated app platform at *.sbrmapps.com and can self-host databases, web apps, automations, wikis, and e-signing. Says how to check the SBRM Wiki for what the platform is and what is on it, when self-hosting beats a new SaaS subscription, and that proposals go to Dylan Gross |
| decision-gate | Put a calibrated yes/no decision model (Jev via the `decision_gate` library from sbrm-org GitHub) in front of a binary decision in SBRM automation: when it fits, the SBRM data rules, install and `decide(job_id, state)`, building a labeled test to set the threshold, and the kill switch |
| web-research | Layered web search and fetching beyond the built-in tools: Tavily API (paid, if key set) plus free fallbacks (DuckDuckGo search, Jina Reader fetch). Fetches take a "what you're looking for" query and return only the matching passages of a page (focus.py, also usable on any saved or pasted text) |
| competitor-pay | Competitive pay research for HR: sweeps local nonprofit career pages and job boards for postings with pay, matches them to SBRM's 16 tracked roles, and syncs the good ones to the "Competitor's Pay" SharePoint list HR uses to set floor pay. Needs extra setup (see below) |
| dataverse | Reading and changing SBRM's Dataverse apps (Donor App, Donor App Dev, HGS, Recovery, Sober Living, and for toolkit admins the Default environment) through one approved path: records (add, update, make inactive, merge; records are never deleted) and the apps themselves (tables, columns, choices, views, forms, sitemaps, Power Automate flows). Claude plans the change, tells you what it changes and how serious it is (large, lasting, can't be fully undone, not tried in Donor App Dev first), and you approve it when Claude Code asks; every change is read back, logged and, where possible, can be reverted. Also: reporting an issue and the `doctor` health check |
| dataverse-setup | One-time setup for the Dataverse connection on your machine: Node, the Dataverse CLI, your own Microsoft sign-in, removing any older hand-built connection or guard, and a test read. Run `/dataverse-setup` |
| teams-tabs | Changing Microsoft Teams channel tabs without clicking through Teams: list a team's channels and tabs, add a tab (including an SBRM Wiki tab on one Department or Notebook), rename or remove one, install or update the app it needs. Claude Code asks you before every change. Access is given by Dylan Gross; needs Node 18+ |
| wrapture | Zero-code call tracing for Python scripts: which functions ran, in what order, how long each took, and the sqlite3/requests/httpx calls underneath. Also a strict stand-in for unittest.mock in tests. Needs Python >=3.12 and `uv`; runs as a throwaway `uv run --with wrapture` overlay; nothing installed |

### Commands
| Command | What it does |
|---|---|
| /prompt | Turns a rough idea into a well-crafted prompt |
| /interview | Extracts specifics, stories, and numbers through targeted questions before drafting |
| /analyze | Structured analysis document |
| /report | Structured report document |
| /sheet | Builds a spreadsheet deliverable (uses the xlsx skill when available, falls back to Python/CSV) |
| /policy | Drafts an organizational policy |
| /write | Multi-angle drafting: three materially different drafts, then synthesis |
| /new-slash-command | Creates a new Claude Code slash command |
| /comp-setup | One-time setup for the competitor-pay skill: dependencies, database, Microsoft 365 sign-in, browser sessions |
| /comp-search | Runs the competitive pay research and syncs qualifying results to SharePoint |

## Install (Claude Code)
1. Add the marketplace:

   ```
   /plugin marketplace add sbrm-org/sbrm-claude-toolkit
   ```

2. Install the plugin:

   ```
   /plugin install sbrm-toolkit@sbrm-claude-toolkit
   ```

Skills load automatically when relevant; commands are available as `/prompt`, `/write`, etc.

**If updates stop working.** Claude Code keeps its own copy of the marketplace, and if that copy goes stale, new versions never arrive. In Claude Code, type `/plugin`, open **Marketplaces**, choose `sbrm-claude-toolkit`, then **Update marketplace**. Then open **Installed**, choose `sbrm-toolkit`, then **Update now**. Or, in a terminal, run `claude plugin marketplace update sbrm-claude-toolkit` and then `claude plugin update sbrm-toolkit@sbrm-claude-toolkit`. Restart Claude Code afterwards.
## Extra setup: Dataverse
The plugin includes five read-only Dataverse connections and a guard that blocks any Dataverse write that does not go through the approved path. The connections show as failing in `/mcp` until your machine is set up: run `/dataverse-setup` once. Reading works for anyone whose Microsoft account can open the app. Changing is a separate permission per person per app, kept in a Write Access table inside each Dataverse environment (not in this repository): **write** (records), **develop** (records and the app: tables, columns, views, forms, flows) or **admin** (everything, including deleting app parts and running the toolkit itself); merging records is its own yes/no. Ask Dylan Gross. Your own Dataverse security role must also allow a change; the health check tells you when it does not.

## Extra setup: competitor-pay
Everything else in this plugin works the moment it is installed. `competitor-pay` does not, because it writes to a Microsoft 365 SharePoint list and this repository is public, so the list's address is not committed here.

After installing the plugin, run `/comp-setup` in Claude Code and follow it. It walks through the whole thing one step at a time and assumes no technical background. Two items it cannot get for you:

- **The list address and service account.** Ask Dylan for the `site_id` and `list_id`, and for which Microsoft 365 account is the SharePoint service account. They all go in `~/.competitor-pay/config.local.json` (`/comp-setup` asks for the account and saves it there for you):

  ```json
  {"sharepoint": {"site_id": "...", "list_id": "...", "account": "..."}}
  ```

  Nothing else in the skill reads these directly, so this one file is the whole configuration.

- **Microsoft 365 access.** `/comp-setup` step 4 handles the sign-in. On a machine without the `ms365` command it falls back to the Microsoft 365 MCP server, which Claude Code can add for you.

Run `/comp-search --dry-run` first. A real run takes 45 to 90 minutes and opens browser windows as it goes, which is normal.
## Using skills on claude.ai (no Claude Code needed)
The `claude-ai-zips/` folder contains upload-ready zips of the skills most useful in plain claude.ai chat: `humanizer`, `nonprofit-ops-coach`, `non-coding-protocols`, `sbrm-notion`, and `anthropic-docs`.

To install one: on claude.ai go to **Settings > Capabilities > Skills** and upload the zip. The skill then activates automatically in your chats when relevant.
## Notes
- All content has been sanitized for distribution: no internal paths, credentials, or personal infrastructure references.
- Maintained by Dylan Gross. Report issues or suggestions directly.
