# Start here

This kit turns an empty folder into a TishU repo that Claude Code can build step by step.
You type `/next`, approve a plan, check the result, and say "commit". Repeat 28 times.

## 1. One-time setup (about an hour)

You need:
- A Claude Pro, Max, Team or Enterprise plan (Claude Code isn't in the free plan)
- A GitHub account and a Cloudflare account (the free plan is enough)
- Git, and Node.js 22 or later. Then run `corepack enable` once so `pnpm` works.
- On Windows: WSL 2 with Ubuntu; do everything below inside it.
- Claude Code: `curl -fsSL https://claude.ai/install.sh | bash`, then `claude --version` to check.

## 2. Make the repo

```bash
mkdir tishu && cd tishu
# unzip tishu-kit.zip here so CLAUDE.md sits at the top of this folder
git init
git add -A
git commit -m "chore: TishU build kit"
```

Your folder should look like this:

```
tishu/
├─ START-HERE.md          this file
├─ CLAUDE.md              rules Claude Code loads every session
├─ .claude/
│  ├─ settings.json       safe commands allowed; deploys and pushes always ask you
│  └─ skills/             the /next, /step, /verify and /progress commands
├─ docs/
│  ├─ tech-plan.md        what to build (the engineering version of the plan doc)
│  ├─ build-guide.md      25 steps + 3 gates, in order
│  ├─ progress.md         the checklist Claude ticks off
│  ├─ quick-send-worker.js  the live Quick Send code
│  └─ design/             every screen's design source + the logo
└─ .gitignore
```

Optional: export each screen of the design canvas as a PNG into `docs/design/png/` with the same names
as the `.dc.html` files. Claude Code can read images, so it matches the look more closely.

## 3. Build, one step at a time

```bash
claude
```

The first time, Claude Code asks whether you trust this folder. Say yes: the list of safe commands in
`.claude/settings.json` only takes effect after that. Then type:

```
/next
```

Claude reads `docs/progress.md`, picks the next step, tells you anything you must do first (like logging in
to Cloudflare), shows a plan and **waits for your approval**. After you approve, it builds, runs the checks,
and gives you a short list to check yourself. When you're happy, say **"commit"**. Then:

```
/clear
/next
```

| Command | What it does |
| --- | --- |
| `/next` | Starts the next unfinished step, or finishes committing the current one |
| `/step 07` | Runs or redoes one step (use `A`, `B`, `C` for the gates) |
| `/verify` | Re-runs all checks for the current step and commits it when you agree |
| `/progress` | Shows where you are and what you need to prepare next |
| `Esc` | Stops Claude mid-way |
| `/rewind` | Undoes back to before an earlier message (code, conversation, or both) |
| `/clear` | Fresh session; do this between steps |
| `Shift+Tab` | Switches between Manual, accept-edits and plan modes |

## 4. Things only you can do

Claude will stop and ask when it's time for these:
- `npx wrangler login` (Step 02) and creating the empty GitHub repo (Step 05)
- Creating a Cloudflare API token and adding GitHub secrets (Step 05)
- Running `wrangler secret put` for the push keys (Step 16)
- Running `pnpm admin:bootstrap --env production` to create your admin account (Gate A)
- Testing on your phone, especially push notifications on staging (Steps 15–17)
- Using TishU with the team for 2–3 days and writing down what annoys you (Gate B)

Deploys, `git push` and anything touching production always ask you first, because of `.claude/settings.json`.

## 5. Before you start, decide

The plan assumes these. Tell Claude in your first session if any is different:
- **Platform:** Cloudflare only.
- **Domain:** none yet, so workers.dev URLs. If you buy one, connect it before interns join (Gate A):
  sign-ins, installed apps and push permissions belong to one web address.
- **Button colour:** the blue in the designs.
- **Reminders:** 3 hours before a deadline; quiet hours 10 PM–7 AM IST.

## 6. If something goes wrong

- Claude going the wrong way: press `Esc` and say what's wrong.
- A change broke things: `/rewind` to before that message. For files changed by shell commands, use
  `git restore .` to go back to your last commit.
- A session got long and Claude forgets rules: `/clear`, then `/step <number>`.
- To continue yesterday's session: `claude --continue`.
