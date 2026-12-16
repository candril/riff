// OTUI_TREE_SITTER_WORKER_PATH is defined at compile time via build script
// This allows the tree-sitter worker to be found in compiled binaries

import { createApp } from "./app"
import { loadPrSession } from "./providers/github/session"
import { getCurrentRepo } from "./providers/github/exec"
import { resolveCurrentPr } from "./providers/current-pr"
import { createDemoRepo } from "./providers/demo"
import { findRepoRoot, resolveStorageWithConfirmation } from "./storage/resolve"
import { keyLocalReview, keyPrSource, liveKeyContext, sourceDirectory } from "./storage/review-key-resolve"
import { runCommand } from "./providers/review-head"
import { runCommentsCli } from "./cli/comments"
import { runGotoCli } from "./cli/goto"
import { runOpenCli } from "./cli/open"
import { runThreadsCli } from "./cli/threads"
import { runEditsCli } from "./cli/edits"
import { runUsageCli } from "./cli/usage"
import { runRecentCli } from "./cli/recent"
import { parseArgs, type CliArgs } from "./cli/args"
import { linkSessionFromFlag } from "./cli/opencode-session"
import { detectVcs, getLocalDiff, liveTargetOf } from "./providers/local"
import { lookupPrs } from "./providers/github/lookups"
import { getCurrentRepoRef } from "./providers/repo"
import { loadKnownRepos } from "./features/open-pr/known-repos"
import { clipboardReference } from "./features/open-pr/reference"
import { readClipboard } from "./utils/clipboard"
import { runOpenPrScreen, type OpenPrScreenDeps } from "./app/open-pr"

export { parseArgs, probePath, type CliArgs, type PathKind } from "./cli/args"
import * as readline from "readline"
import { version } from "./version"
import { reportProgramStatus } from "./utils/program-status"

// ============================================================================
// Version
// ============================================================================

const VERSION = version

// ============================================================================
// CLI Help
// ============================================================================

const HELP_TEXT = `
\x1b[1mriff\x1b[0m - Terminal-based code review companion

\x1b[1mUSAGE\x1b[0m
    riff [OPTIONS] [TARGET]

\x1b[1mDESCRIPTION\x1b[0m
    Review code changes with minimal distractions. Supports GitHub PRs (via gh
    CLI) and local changes (commits, branches, jj revsets).

    Comments are stored locally in .riff/ and can be synced to GitHub when ready.

\x1b[1mTARGETS\x1b[0m
    \x1b[36m(no argument)\x1b[0m              Review uncommitted changes; with none, or outside a repo, ask for a PR to open
    \x1b[36mpr\x1b[0m                        Review PR for current branch/bookmark
    \x1b[36m<pr-number>\x1b[0m               Review GitHub PR in current repo (e.g., 123 or #123); with no repo detected, ask which
    \x1b[36m<revision>\x1b[0m                Review local commits (e.g., HEAD~3, main..HEAD, @-)
    \x1b[36m<workspace>@\x1b[0m              Review another jj workspace's changes since trunk, as plain riff does yours
    \x1b[36m<path>\x1b[0m                    Read a file or directory as files (e.g., ., src/, src/app.ts)
    \x1b[36mgh:<owner>/<repo>#<pr>\x1b[0m   Review PR from any GitHub repository
    \x1b[36m<github-url>\x1b[0m              Review PR from GitHub URL; a #fragment opens the comment, review or file it links to

\x1b[1mEXAMPLES\x1b[0m
    \x1b[2m# Review uncommitted changes\x1b[0m
    $ riff

    \x1b[2m# Review PR for the current branch/bookmark\x1b[0m
    $ riff pr

    \x1b[2m# Review a PR in the current repo\x1b[0m
    $ riff 123
    $ riff #123

    \x1b[2m# Review last 3 commits\x1b[0m
    $ riff HEAD~3

    \x1b[2m# Review changes between branches\x1b[0m
    $ riff main..feature-branch

    \x1b[2m# Review jj revset (parent change)\x1b[0m
    $ riff @-

    \x1b[2m# Review what an agent did in another jj workspace; its comments land in that workspace's .riff/\x1b[0m
    $ riff agent-1@

    \x1b[2m# Read files rather than a diff — a path that exists wins over a revision\x1b[0m
    $ riff .
    $ riff src/
    $ riff src/app.ts

    \x1b[2m# Read a markdown file rendered immediately; gR returns to source\x1b[0m
    $ riff --render specs/design.md

    \x1b[2m# Review PR from any repo\x1b[0m
    $ riff gh:facebook/react#1234
    $ riff https://github.com/facebook/react/pull/1234

    \x1b[2m# Open a PR at a review comment; goto hands the link to a riff that already has the PR open\x1b[0m
    $ riff https://github.com/facebook/react/pull/1234#discussion_r987654
    $ riff goto https://github.com/facebook/react/pull/1234#issuecomment-123456

\x1b[1mOPTIONS\x1b[0m
    \x1b[33m-o, --open\x1b[0m                Ask for a PR to open: a link, 123, repo#123, repo/123 or owner/repo#123
    \x1b[33m--demo\x1b[0m                    Review a repository riff generates: no network, no gh
    \x1b[33m--render\x1b[0m                  Open a single markdown file rendered (no effect on other targets)
    \x1b[33m-r, --revision <rev>\x1b[0m      Read <rev> as a revision, even where a path of that name exists
    \x1b[33m--opencode-session <id>\x1b[0m   Link the opencode session for this review, as choosing it for /opencode would
    \x1b[33m-h, --help\x1b[0m                Show this help message
    \x1b[33m-v, --version\x1b[0m             Show version number

\x1b[1mRUNNING INSTANCE\x1b[0m
    riff goto <github-pr-url>               Show the link's comment, review or file in the riff that has
                                            that PR open; exits 1 when none has, never starts one
    riff open                               In a new tmux window left of yours: this workspace's PR when
                                            everything is pushed and it has an open one, else its changes
                                            against trunk; outside tmux prints the command
    riff open <github-pr-url> [file[:line]] Show the PR, or that line of it: in the riff that has it open,
                                            else in a new tmux window left of yours

\x1b[1mAGENT THREADS\x1b[0m
    riff threads list [--json]              The PR's agent threads: id, anchor, state, last message
    riff threads reply <id> <text>          Answer a thread as opencode
    riff threads resolve <id>               Mark a thread resolved
    riff threads new <file:line|pr> <text>  Start a thread as opencode
                                            Each takes --pr <url|owner/repo#N>; else the checkout's PR
    riff threads install-skill              Install the opencode skill (~/.config/opencode/skills/riff-threads)
                                            that tells the session /opencode sends threads to how to handle them
    riff edits list [--json]                The review's edits made with ge: id, lines, state; --pr as above

\x1b[1mUSAGE\x1b[0m
    riff usage [--json]                     How often each action ran, on its key and from Ctrl+p,
                                            least used first; counted in ~/.riff/usage.json

\x1b[1mRECENT REVIEWS\x1b[0m
    riff recent [--json]                    The reviews riff opened, newest first, * while still open;
                                            kept in ~/.riff/recent.json

\x1b[1mLOCAL COMMENTS\x1b[0m
    \x1b[2mThe comments a review stores in .riff/, from the command line. Never touches GitHub.
    In the app, x marks a local thread resolved — resolved local threads are never
    published — and "Clear Local Comments" (Ctrl+p) deletes them all.\x1b[0m
    riff comments [--json] [--all] [--path P] [TARGET]  List local comments; --all adds the branch's review
    riff comments add --file F --line N     Write one from outside riff (body on stdin)
    riff comments edit <id> [TARGET]        Rewrite its body (body on stdin)
    riff comments fetch [TARGET]            Pull a PR's comments into .riff/ (default: this branch's)
    riff comments resolve <id> [TARGET]     Mark a thread done (it will never be published)
    riff comments unresolve <id> [TARGET]   Reopen it
    riff comments remove <id> [TARGET]      Delete one comment
    riff comments clear [TARGET]            Delete every local comment
    riff comments install-skill [--global]  Install the Claude Code skill for working through them
                                            (this repo, or ~/.claude for every repo)

    \x1b[2mOr install riff's Claude Code plugin once, for every repo:\x1b[0m
    $ claude plugin marketplace add candril/riff
    $ claude plugin install riff@riff
    \x1b[2mThen, in any Claude session: "look at the riff comments".\x1b[0m

\x1b[1mKEYBOARD SHORTCUTS\x1b[0m
    \x1b[2mPress \x1b[0mg?\x1b[2m in the app for the keymap, \x1b[0mCtrl+p\x1b[2m for every action
    available right now with its shortcut.\x1b[0m

    \x1b[1mNavigation\x1b[0m
    j/k  h/l                  Move down/up, left/right
    w/b/e                     By word
    f/t  ;/,                  Find character on the line, repeat
    Ctrl+d / Ctrl+u           Half page down/up
    gg / G                    Go to top/bottom
    ]c / [c                   Next/previous hunk
    ]f / [f                   Next/previous file
    ]m / [m                   Next/previous mark
    ]u / [u                   Next/previous unviewed file
    ]o / [o                   Next/previous outdated file (viewed, then changed)
    ]g / [g                   Next/previous commit's diff
    s                         Flash jump — to a match, or a file by its path
    Ctrl+o / Ctrl+i           Jumplist back/forward

    \x1b[1mPanels\x1b[0m
    Ctrl+b                    Toggle file tree panel
    Ctrl+t                    Toggle comments panel
    Ctrl+r                    Open the chat with riff's agent / close it
    Ctrl+h / Ctrl+l           Move focus left/right
    Ctrl+e                    Expand focused panel to full width
    Ctrl+f                    Find files (fuzzy)
    Ctrl+s                    Find in the diff, from the word under the cursor
    Ctrl+g                    Pick a commit to scope the diff to
    /                         Filter the file tree by path (tree focused)
    Backspace                 Clear that filter, from anywhere
    i                         Toggle PR overview / diff (PR mode)
    Esc                       Leave single-file view

    \x1b[1mReviewing\x1b[0m
    v                         Mark file as viewed
    V                         Visual line select
    c / C                     Comment on the line, inline / via $EDITOR
    y / Y                     Yank line or selection, without / with markers
    Enter                     Open the thread here, or reveal context lines
    ]r / [r                   Next/previous unresolved thread
    gC                        Find a comment (fuzzy, whole review)
    gB                        Who last changed this line
    gb                        Blame column for this file

    \x1b[1mComments panel\x1b[0m
    x                         Toggle the thread resolved
    r / e / d                 Reply / edit / delete
    y                         Copy a link to the comment
    o                         Open its file in $EDITOR at its line
    S                         Post this comment now (PR mode)

    \x1b[1mWriting a comment\x1b[0m
    Enter / Ctrl-s            Save the draft locally
    Ctrl-p                    Save and publish it now (PR mode)
    Ctrl-j                    Newline
    Ctrl-g                    Continue in $EDITOR
    Ctrl-o                    Suggestion block of the commented lines
    Ctrl-y                    Accept a picker's match (as Tab and Enter)
    @                         Mention picker
    \`                         Picker over the diff's symbols, inside a code span

    \x1b[1mSearch & Folds\x1b[0m
    /  ?                      Search forward/backward
    n / N                     Next/previous match
    *  #                      Search the word under the cursor
    za / zo / zc              Toggle / open / close fold at cursor
    zR / zM                   Open / close every fold

    \x1b[1mGitHub\x1b[0m
    gS                        Submit review (Enter submits, Ctrl-J newline)
    gs                        Sync edits/replies/resolutions to GitHub
    gi                        PR overview panel
    go / gy / gY              Open PR / copy its URL / copy permalink
    gP                        Create PR (local) or edit PR title & body
    gc                        Checkout the PR branch, open the file in $EDITOR

    \x1b[1mGeneral\x1b[0m
    gr                        Refresh diff, commits and comments
    gf / gF                   Follow the link under the cursor / in a tmux window
    gx                        Open the URL under the cursor in a browser
    ge / gE                   Open the current file in $EDITOR / in a tmux window
    gd / gD                   Diff this file in $EDITOR / a tmux pane
    Ctrl+p                    Action menu
    g?                        Keymap overlay
    q                         Quit

\x1b[1mCONFIGURATION\x1b[0m
    Config file: ~/.config/riff/config.toml

    Environment variables:
    \x1b[33mEDITOR\x1b[0m                    Editor for comments, PR bodies and gf
                              (falls back to $VISUAL, then nvim)
    \x1b[33mGH_REPO\x1b[0m                   owner/repo override for repo detection

    Storage config example:
    \x1b[2m[storage]
    basePath = "~/code"  # Auto-detect repos here

    [storage.repos]
    "owner/repo" = "~/code/repo"  # Explicit mapping\x1b[0m

    Ignore patterns example:
    \x1b[2m[ignore]
    patterns = ["package-lock.json", "*.generated.*"]\x1b[0m

    Background comment poll:
    \x1b[2m[poll]
    interval = 300  # seconds between checks; 0 disables
    onFocus = true  # skip ticks while unfocused, refresh on focus-in
                    # (in local mode this is what re-reads the diff and .riff/)\x1b[0m

    Full documentation: \x1b[36mhttps://candril.github.io/riff/\x1b[0m

\x1b[1mSTORAGE\x1b[0m
    Comments and session data are stored in:
    - \x1b[36m<repo>/.riff/\x1b[0m           When inside a git/jj repository
    - \x1b[36m~/.riff/\x1b[0m                Global fallback for non-repo contexts

    - \x1b[36m~/.riff/<owner>-<repo>/<bookmark>/\x1b[0m
                              Comments, agent threads and chat of a GitHub
                              review, shared by a PR and the local changes
                              on its bookmark

    For remote PRs, riff uses configured repo mappings or auto-detects
    local clones via the storage.basePath config option.

\x1b[1mREQUIREMENTS\x1b[0m
    - \x1b[33mgh\x1b[0m CLI (for GitHub PR features): https://cli.github.com/
    - \x1b[33mgit\x1b[0m or \x1b[33mjj\x1b[0m (for local diff features)

`

/**
 * Print help message and exit
 */
function printHelp(): void {
  console.log(HELP_TEXT.trim())
  process.exit(0)
}

/**
 * Print version and exit
 */
function printVersion(): void {
  console.log(`riff ${VERSION}`)
  process.exit(0)
}

// ============================================================================
// CLI Argument Parsing
// ============================================================================

// ============================================================================
// User Confirmation Prompt
// ============================================================================

/**
 * Prompt user for confirmation (Y/n)
 */
async function promptConfirm(message: string): Promise<boolean> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    })

    rl.question(message, (answer) => {
      rl.close()
      // Default to yes if empty, only "n" or "no" means no
      const normalized = answer.trim().toLowerCase()
      resolve(normalized !== "n" && normalized !== "no")
    })
  })
}

/**
 * Confirm storage location with user if auto-detected via basePath
 */
async function confirmStorageLocation(source: string): Promise<void> {
  await resolveStorageWithConfirmation(source, async (repoPath, ownerRepo) => {
    // No one to ask: `riff comments` run from a script or a Claude session
    // has no TTY, and a readline prompt there would hang forever. An
    // auto-detected clone is the best guess we have — take it.
    if (!process.stdin.isTTY) {
      console.log(`Using ${repoPath} for ${ownerRepo}`)
      return true
    }
    console.log(`\nFound local clone for ${ownerRepo}:`)
    console.log(`  ${repoPath}`)
    const confirmed = await promptConfirm("Use this location? [Y/n] ")
    console.log() // blank line before TUI starts
    return confirmed
  })
}

// ============================================================================
// Main
// ============================================================================

/**
 * The storage source id for a CLI target — the same mapping the TUI uses,
 * so `riff comments` sees exactly the comments `riff <target>` shows.
 */
async function resolveSourceForCli(target: string | undefined): Promise<string> {
  const parsed = parseArgs(target ? [target] : [])
  if (parsed.error) throw new Error(parsed.error)
  if (parsed.type !== "pr") {
    // A path is a way of looking at the working copy, not a review of its
    // own — its notes belong in the same store `riff` writes to (spec 084).
    const source = parsed.type === "files" ? "local" : parsed.target ?? "local"
    await confirmStorageLocation(source)
    await keyLocalSource(source)
    return source
  }
  const prNumber = parsed.prNumber ?? (await resolveCurrentPr())
  const { owner, repo } =
    parsed.owner && parsed.repo ? { owner: parsed.owner, repo: parsed.repo } : await getCurrentRepo()
  const source = `gh:${owner}/${repo}#${prNumber}`
  await confirmStorageLocation(source)
  await keyPrSource(source, liveKeyContext())
  return source
}

/** Files a local review under the bookmark it is on, so it shares its store with the bookmark's PR. */
async function keyLocalSource(source: string): Promise<void> {
  const cwd = await sourceDirectory(source, process.cwd(), runCommand)
  await keyLocalReview(source, liveKeyContext(cwd))
}

/** `--opencode-session`: kept as the review's choice before the app links it; a session that cannot be kept is said, and riff opens anyway. */
async function applySessionFlag(args: CliArgs, source: string): Promise<void> {
  if (!args.opencodeSession || args.demo) return
  const failed = await linkSessionFromFlag(source, args.opencodeSession, process.cwd())
  if (failed) console.error(`riff: --opencode-session ${args.opencodeSession} not kept: ${failed}`)
}

/** A range ending at the work in progress, reviewed live as plain `riff` is. */
async function liveTarget(target: string | undefined): Promise<string | undefined> {
  if (!target || (await detectVcs()) !== "jj") return target
  return liveTargetOf(target, (argv) => runCommand(argv, process.cwd()))
}

async function readLocalChanges(): Promise<"some" | "none" | "unreadable"> {
  try {
    return (await getLocalDiff()).trim() ? "some" : "none"
  } catch {
    return "unreadable"
  }
}

/**
 * The screen for a `riff` with nothing to review, or a PR with no repository to
 * look in (spec 112). A PR chosen there goes into `args`, so the rest of startup
 * is what `riff gh:owner/repo#123` runs.
 */
async function askForPr(args: CliArgs): Promise<"continue" | "quit"> {
  if (args.demo || !process.stdin.isTTY || !process.stdout.isTTY) return "continue"

  if (args.type === "pr") {
    if (args.owner || (await getCurrentRepoRef())) return "continue"
    return runScreen(args, {
      current: null,
      hasLocalReview: false,
      nothingHere: (await findRepoRoot()) ? "No GitHub repo detected here" : "Not in a repository",
      clipboard: null,
      typed: args.prNumber === undefined ? undefined : String(args.prNumber),
    })
  }

  if (args.type !== "local" || args.target) return "continue"
  const local = await readLocalChanges()
  if (local === "some" && !args.open) return "continue"

  const [current, repoRoot, clipboard] = await Promise.all([getCurrentRepoRef(), findRepoRoot(), readClipboard()])
  return runScreen(args, {
    current,
    hasLocalReview: local !== "unreadable",
    nothingHere: local === "some" ? null : repoRoot ? "No changes to review here" : "Not in a repository",
    clipboard: clipboardReference(clipboard, { current, known: loadKnownRepos() }),
  })
}

async function runScreen(
  args: CliArgs,
  deps: Omit<OpenPrScreenDeps, "known" | "lookup">
): Promise<"continue" | "quit"> {
  const outcome = await runOpenPrScreen({ ...deps, known: loadKnownRepos(), lookup: lookupPrs })
  if (outcome.kind === "quit") return "quit"
  if (outcome.kind === "pr") {
    args.type = "pr"
    args.owner = outcome.choice.owner
    args.repo = outcome.choice.repo
    args.prNumber = outcome.choice.number
  }
  return "continue"
}

async function main() {
  if (process.argv[2] === "goto") {
    process.exit(await runGotoCli(process.argv.slice(3)))
  }

  if (process.argv[2] === "open") {
    process.exit(await runOpenCli(process.argv.slice(3)))
  }

  if (process.argv[2] === "threads") {
    process.exit(await runThreadsCli(process.argv.slice(3)))
  }

  if (process.argv[2] === "edits") {
    process.exit(await runEditsCli(process.argv.slice(3)))
  }

  if (process.argv[2] === "usage") {
    process.exit(runUsageCli(process.argv.slice(3)))
  }

  if (process.argv[2] === "recent") {
    process.exit(runRecentCli(process.argv.slice(3)))
  }

  if (process.argv[2] === "comments") {
    try {
      process.exit(await runCommentsCli(process.argv.slice(3), { resolveSource: resolveSourceForCli }))
    } catch (error) {
      console.error("riff comments:", error instanceof Error ? error.message : error)
      process.exit(1)
    }
  }

  const args = parseArgs(process.argv.slice(2))

  // Handle flags
  if (args.help) {
    printHelp()
  }
  if (args.version) {
    printVersion()
  }
  if (args.error) {
    console.error(`riff: ${args.error}`)
    process.exit(1)
  }
  if (args.demo) {
    // Reviewing the fixture means being inside it: riff reads the repository from
    // the working directory, and the demo's drafts belong in the fixture's .riff/,
    // not in whatever repository the demo was launched from.
    console.log("Building the demo repository...")
    process.chdir(await createDemoRepo())
  }

  reportProgramStatus()

  try {
    if (await askForPr(args) === "quit") process.exit(0)

    if (args.type === "pr") {
      if (!args.prNumber) {
        console.log("Resolving PR for current branch...")
        args.prNumber = await resolveCurrentPr()
      }

      // Settle storage before fetching: the confirmation prompt is answered
      // up front rather than after a wait, and the resolved path is cached
      // for the comment files the fetch is about to write.
      const { owner, repo } =
        args.owner && args.repo
          ? { owner: args.owner, repo: args.repo }
          : await getCurrentRepo()
      const source = `gh:${owner}/${repo}#${args.prNumber}`
      await confirmStorageLocation(source)

      console.log(`Fetching PR #${args.prNumber}...`)
      const { prInfo, diff, comments, viewedStatuses, headSha } = await loadPrSession(
        args.prNumber!,
        owner,
        repo
      )

      await applySessionFlag(args, source)

      await createApp({
        mode: "pr",
        diff,
        comments,
        prInfo,
        githubViewedStatuses: viewedStatuses,
        headSha,
        demo: args.demo,
        link: args.link,
      })
    } else if (args.type === "files") {
      await confirmStorageLocation("local")
      if (!args.demo) await keyLocalSource("local")
      await applySessionFlag(args, "local")

      await createApp({
        mode: "local",
        filesTarget: args.filesTarget,
        render: args.render,
        demo: args.demo,
      })
    } else {
      // Local diff mode - confirm storage for local source
      const target = args.demo ? args.target : await liveTarget(args.target)
      const source = target ?? "local"
      await confirmStorageLocation(source)
      if (!args.demo) await keyLocalSource(source)
      await applySessionFlag(args, source)

      await createApp({
        mode: "local",
        target,
        demo: args.demo,
      })
    }
  } catch (error) {
    console.error("Failed to start riff:", error instanceof Error ? error.message : error)
    process.exit(1)
  }
}

main()
