# Claude Status Panel

A side panel for [Claude Code](https://claude.com/claude-code) that shows what the agent is doing while it works, plus an optional Catppuccin Mocha theme.

| Plugin | What it adds |
| --- | --- |
| `status-panel` | The **Status** side panel (`/status-panel`) |
| `catppuccin-mocha` | A Catppuccin Mocha colour theme (pick it in `/theme`) |
| `progress-band` | A loading bar above the prompt with the task list's progress and one line per subagent |

## What the panel shows

- **▴ Compact** (under the mascot controls) folds the header into one line: status, context, folder, branch and changed files, and the fullest plan limit; **▾ Expand** brings the cards back. The choice is kept across sessions.
- **Mascot** of your choice that dances while Claude is working: click **🖼 Change mascot** and pick any GIF (it plays on desktop and becomes coloured block art in the terminal). None is bundled, so the slot stays blank until you pick one; **✕ Remove** clears it.
- **Waiting on you**: while the session waits on you (a permission prompt, a question, an open dialog) the header says so in amber, *⏸ waiting on you · permission prompt*, and the mascot rests. Still waiting after 30 seconds, a notification follows (*Claude needs your approval to go on*); answering in time sends none.
- **Context meter** under the model: how full the context window is (`71% context · 142k / 200k`), green, then amber from 60%, red from 80%, where a **Compact** button appears between turns. Click it for the window by category, as `/context` lists it (system prompt, MCP tools, memory files, skills, messages), largest first.
- **Working directory**, clickable to open it in Finder, with its **git** branch, commits ahead/behind, and how many files are changed or untracked (click to open the **Git** tab). It re-reads after each edit, write or command and at the end of each turn; ↻ re-checks it.
- **Signed in as** – how Claude Code is logged in (Claude account and its email, OAuth token, API key and where it comes from, or a cloud provider) and the plan (Claude Pro / Max / Team / Enterprise, or pay-as-you-go API), read from `claude auth status`; ↻ re-checks it. On a subscription, the plan's usage limits too (5-hour and weekly: how much is used and when it resets), with one notification as a limit passes 80% and another at 95%. With an API key or a cloud provider, the session's cost so far, an estimate priced as `/cost` prices it.
- **A notification when a long turn ends** (a minute or more): *Done after 4m 12s · “your prompt”*, through your usual notification channel. Interrupting a turn sends none.
- Six tabs:
  - **Summary** – a short running summary of the session, rewritten after each prompt (↻ Refresh to redo it now), and under it the session's statistics in four cards, each figure shown once: **Files read**; **Files written** with the lines added and removed; **Tool calls** with failures (click to see just the failed calls in Activity), time in all and per call, calls by subagents and the three slowest; **Session**: prompts, tokens, age. Click the title of one of the first three to list each file or tool and how many times. **⧉ Copy report** puts the whole session on the clipboard as Markdown (summary, statistics, files written, and the kept tool calls per prompt); where a surface has no clipboard it is saved as `~/claude-session-<time>.md`.
  - **Activity** – every tool call grouped by prompt (newest first): file reads with line numbers, edits as coloured diffs, command and tool output pretty-printed. Search box (`is:failed` keeps only failed calls), **Load more** for earlier prompts, and each prompt heading scrolls the chat back to where it was sent.
  - **Agents** (with how many are running) – every subagent and background command this session started, running ones first: what it is doing, its type, whether it runs in the background, how long it ran, tokens and model, and its latest step. A finished one stays with ✓ done, ✕ failed or ■ stopped and its last word; click a background command to see it in full. The list follows Claude Code's own task list, polled while something runs.
  - **Git** (with how many files changed) – the repository at hand. The branch, what it tracks and how far ahead or behind, with **↓ Pull** and **↑ Push** (a branch that tracks nothing is pushed to `origin` and tracks it from then on). **Changes**: each file with its staged and unstaged status; click one for its diff against `HEAD`; **＋ stage**, **− unstage** and **↺ discard** per file, or **Stage all**, **Unstage all** and **⚠ Discard all** (`git reset --hard`). **Commit**: write the message, or **✎ Draft message** has Haiku write one in Conventional Commits form from what the commit would take (the staged changes, or with none staged everything, new files too) and the session's summary; read it over, then **✓ Commit** (with nothing staged it stages everything first; pressed with an empty box it drafts first). **↶ Undo last commit** keeps its changes staged (`git reset --soft HEAD~1`). **Stashes**: stash the changes (new files too), pop or drop one. **Branches**: switch to one, merge it into the current one, or name a new one to create it from here. What each command printed shows at the top. Discard, Discard all, Drop and Undo last commit take a second press to confirm. Outside a repository, **⎇ Init git here** starts one, and while the folder is empty (a lone `.DS_Store` aside, which is removed first) you can clone one into it by its URL. A repository with no remote gets a box to add one as `origin` by its URL, so Push and Pull have somewhere to go.
  - **Fornix** – one card per [fornix](https://github.com/ZGA2519/fornix) project-memory MCP server in the working directory's `.mcp.json` (`fornix`, or `fornix-<repo>` per repo in a folder over several), plus any whose tools the session calls: connected or not, memories per scope, top tags, the newest memories, and how many memories this session recalled and wrote (↻ Refresh to re-read). **Off / Read-only / Full / Detail** switch that server's sync by writing or removing its `.sync-on` flag (Off skips `/context-stop-sync`'s final flush, and says so). **Detail** is fornix's detail mode, full sync plus every prompt and tool call logged to the `detail` scope; the card shows how many actions are logged, or that nothing is because fornix logs only a repo opened on its own, not a `fornix-<repo>` store in a folder over several, and each card has a search box over that server's memories. With no server set up, **Init fornix** runs `uvx fornix setup -y` in the working directory, and **Set root** runs `.fornix/setup.sh --set-root` there for a folder over several repos.
  - **History & Snippets** – what this folder keeps. **Snippets** first: prompts you reuse, kept across sessions: type one in the prompt box (several lines are fine) and press **＋ Save prompt box**; click a saved one to put it back in the box, ready to edit and send; ✕ removes it. Then **History**: earlier sessions in this folder, newest first: the summary's headline, when, prompts, tool calls and lines changed; open one for its summary, **⧉ Copy** for its Markdown report. A session is kept once its first summary is written; the newest 20 across folders stay.

## Progress band

A band just above the prompt box that shows how far through its task list Claude is:

- **Main bar** – step *n* of *total*, the current step and a percentage. On desktop, one rounded segment per step on a coral gradient, the active one pulsing; in the terminal, a thin gradient line. Green with ✓ when every step is done. Fed by the desktop app's task list, `TodoWrite`, the `TaskCreate`/`TaskUpdate` tools, or the band's own plan tool (below).
- **Activity bar** – while a turn runs with no plan: *Working*, the tool calls so far, the latest tool and the elapsed time, over a sweeping glint.
- **One line per subagent** – its type and task, its own to-do progress if it keeps one, how many tools it has called and the latest one, and a small bar (a sweeping glint when it has no list). Turns to ✓ when the subagent finishes.
- **When it shows** – while a turn runs, and afterwards while a background subagent is still working. A finished list and finished subagents are cleared when the turn ends.

### In the terminal CLI

Some CLI setups give Claude no task-list tool, so nothing would feed the bar. In interactive terminal sessions the band registers its own, `mcp__progress-band__plan`, and the first tool result of a turn with no plan carries a one-line reminder to use it. A plugin can't add instructions to Claude's system prompt (Claude Code skips a user-installed plugin's prompt hooks), so Claude may still skip the plan for short tasks; the activity bar shows then. For a plan on every multi-step task, add this line to your `~/.claude/CLAUDE.md`:

```
For any request that takes three or more steps, keep a plan with mcp__progress-band__plan: the whole list first, then advance: true as each step finishes.
```

## Install

In Claude Code (terminal), at the prompt:

```
/plugin install status-panel --marketplace ZGA2519/claude-status-panel
/plugin install catppuccin-mocha --marketplace ZGA2519/claude-status-panel
/plugin install progress-band --marketplace ZGA2519/claude-status-panel
```

Answer `y` to add the marketplace and pick a scope (user = every session).

Or from a shell:

```bash
claude plugin install status-panel --marketplace ZGA2519/claude-status-panel
```

Then:

- open the panel with `/status-panel` (it also opens by itself in wide terminals and in the desktop app),
- pick the theme with `/theme` → **Catppuccin Mocha** (terminal CLI).

Update later with `claude plugin update status-panel@claude-status-panel`, then `/reload-plugins` in open sessions.

## Requirements

- A recent Claude Code (built against 2.1.29x). The plugin uses Claude Code's function-hooks API, which is in early access and can change between releases.
- **🖼 Change mascot**: macOS (it opens the macOS file dialog), `python3`, and `ffmpeg` (`brew install ffmpeg`).
- **Open working directory in Finder**: macOS.
- **Git line**: `git` on the PATH; outside a repository the line is hidden.
- **✎ Draft message**: one Haiku request per press, with the diff the commit would take (cut to 12,000 characters), the new files' names, the session's summary and your latest prompt.
- **Pull and Push** run `git pull --no-edit` and `git push` with no terminal to type a password in: they work with an SSH agent or a credential helper, and otherwise fail with git's message rather than wait.
- **Summary tab**: one small Haiku request on your own Claude account after each prompt (the previous summary, your latest prompt, one line per tool call, and Claude's reply cut to 4,000 characters). Nothing is sent anywhere else; everything the panel records stays in your local session.

## Mascot

No mascot ships with the plugin. Each person picks their own GIF with **🖼 Change mascot**; it is converted on their machine and saved in their Claude Code store, so it stays across sessions.

To ship a default for everyone, rebuild the plugin's built-in asset from a GIF you have the rights to:

```bash
cd plugins/status-panel
python3 scripts/build-mascot.py path/to/mascot.gif   # rewrites hooks/mascot-assets.ts
```

## Develop

```bash
claude --plugin-dir plugins/status-panel        # run from the folder, reloads on save
claude plugin test plugins/status-panel          # the test suite
claude plugin validate .                         # marketplace + manifests + hooks
```

`tsconfig.json` extends the types Claude Code writes into `.claude-plugin/types/` the first time it loads the plugin from its folder (as above); they are git-ignored.

The GIF converter lives in `scripts/build-mascot.py`; the panel runs a copy of it from `hooks/build-mascot-script.ts`. After editing the script, refresh that copy with `python3 scripts/build-mascot.py --emit-ts`.
