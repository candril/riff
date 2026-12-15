/**
 * App initialization
 *
 * Loads diff data, comments, sessions, and builds the initial AppState.
 * Also sets up the renderer and UI panel instances.
 */

import { createCliRenderer } from "@opentui/core"
import type { EditsState } from "../features/edits/state"
import { ghostEditsOf } from "../diff-rows/ghost-rows"
import { registerSyntaxParsers } from "../syntax-parsers"
import { PRInfoPanelClass } from "../components"
import { createFileTreeIsland, type FileTreeIsland } from "./file-tree"
import { getLocalDiff, getDiffDescription, getBranchInfo, getLocalCommits } from "../providers/local"
import { parseDiff, sortFiles } from "../utils/diff-parser"
import { buildFileTree, filteredFilenames, collapseTree, expandToFile } from "../utils/file-tree"
import { wasRebased, type VisitWatermark } from "../utils/visit"
import {
  createInitialState,
  loadFileStatuses,
  updateFileStatuses,
  viewedFilenames,
  type AppState,
  type PRInfoPanelSection,
} from "../state"
import { followLoadedMarks } from "../features/marks/load"
import type { Mark } from "../features/marks/types"
import { loadOrCreateSession } from "../storage/session"
import { loadComments } from "../storage/comments"
import { loadViewedStatuses, loadVisit, loadMarks, loadPanelFilters } from "../storage/caches"
import { loadInfoSections } from "../storage/info-sections"
import { mergeGitHubViewedStates } from "../utils/viewed-status"
import { type Comment, type AppMode } from "../types"
import type { ViewerViewedState } from "../providers/github/viewed"
import type { PrInfo } from "../providers/github/types"
import { PR_COMMITS_FETCH_LIMIT } from "../providers/github/session"
import { getTreeSitterClient } from "@opentui/core"
import { FileParses } from "../vim-diff/file-parses"
import type { DiffLineMapping } from "../vim-diff/line-mapping"
import { DiffLineMapping as DiffLineMappingClass } from "../vim-diff/line-mapping"
import { loadConfig, type Config } from "../config"
import { IgnoreMatcher } from "../utils/ignore"
import { loadChat, type SavedChat } from "../storage/chat"
import { hasReviewStore } from "../storage/pr-store"
import { buildFilesDiff, type FilesTarget } from "../providers/files"
import { chatKeyOf } from "./chat-key"
import { commentsInView } from "../utils/notes"
import type { DiffOptionsState } from "../features/diff-view/options-state"
import type { FileContentState } from "../features/file-content/state"
import type { BlockFoldsState } from "../features/folds/block-folds-state"
import type { FileFoldsState } from "../features/folds/file-folds-state"
import type { RenderedMarkdownState } from "../features/rendered-markdown/state"
import type { RenderedRow } from "../features/rendered-markdown/render"
import type { NestedDiffState } from "../features/nested-diff/state"
import type { StructuralDiffState } from "../features/structural-diff/state"

export interface InitOptions {
  mode: AppMode
  target: string | undefined
  filesTarget?: FilesTarget
  diff?: string
  comments?: Comment[]
  prInfo?: PrInfo
  githubViewedStatuses?: Map<string, ViewerViewedState>
  headSha?: string
}

export interface InitResult {
  // Initial app state
  state: AppState
  // Source identifier
  source: string
  // Initial head SHA
  headSha: string
  // Renderer and UI panels
  renderer: Awaited<ReturnType<typeof createCliRenderer>>
  fileTreePanel: FileTreeIsland
}

/**
 * Load diff data and initialize app state
 */
export async function initializeAppState(options: InitOptions): Promise<{
  state: AppState
  source: string
  /** Where the chat's conversation is kept, which unlike every other store tells --files apart from the working copy. */
  chatKey: string
  headSha: string
  // The info panel's to own, not app state's: the sections the reader opened in this review.
  prInfoOpenSections: Set<PRInfoPanelSection>
  /** The review's earlier chat conversation, if it has one; the chat's to own. */
  savedChat: SavedChat | null
  /** The review's saved marks, followed to where their lines are now; the marks factory's to own. */
  marks: readonly Mark[]
  /** When riff last had this PR open, and whether the branch was rewritten since; the visit factory's to own. */
  visit: { watermark: VisitWatermark | null; rebased: boolean }
  /** The viewed and ignored files, which open folded; the file folds factory's to own. */
  foldedFiles: string[]
  config: Config
}> {
  const { mode, target, filesTarget, diff: preloadedDiff, comments: preloadedComments, prInfo, githubViewedStatuses, headSha } = options

  // Build source identifier. A path is a way of looking at the working copy,
  // so its store is the working copy's (spec 084).
  const source = filesTarget
    ? "local"
    : mode === "pr" && prInfo
      ? `gh:${prInfo.owner}/${prInfo.repo}#${prInfo.number}`
      : target ?? "local"

  const chatKey = chatKeyOf(source, filesTarget)

  const isPreloadedPr = mode === "pr" && preloadedDiff !== undefined

  // Nothing below depends on anything else below, and in local mode each
  // entry costs a process spawn — so ask for all of it at once.
  const [localDiff, localBranchInfo, localCommits, loadedComments, session, localViewedStatuses, loadedMarks, panelFilters, prInfoOpenSections, savedChat] =
    await Promise.all([
      isPreloadedPr || filesTarget ? null : loadLocalDiff(target),
      // A path is not a revision, so there is no branch and no commit range
      // behind it to describe.
      mode === "local" && !filesTarget ? getBranchInfo(target) : null,
      mode === "local" && !filesTarget ? getLocalCommits(target).catch(() => []) : null,
      isPreloadedPr ? null : loadComments(source),
      loadOrCreateSession(source),
      loadViewedStatuses(source),
      loadMarks(source),
      loadPanelFilters(source),
      loadInfoSections(source),
      // A review with a store of its own has its chat as an agent thread on the whole review (spec 121), which takes the history over from the file.
      hasReviewStore(source) ? null : loadChat(chatKey),
    ])
  const visit = mode === "pr" ? await loadVisit(source) : null

  // The config's ignore patterns are applied downstream, where they collapse
  // a file rather than hide it; ripgrep has already applied `.gitignore`.
  const filesDiff = filesTarget ? await buildFilesDiff(filesTarget) : null

  const rawDiff = filesDiff ? filesDiff.diff : isPreloadedPr ? preloadedDiff! : localDiff!.diff
  const description = filesDiff
    ? describeFiles(filesTarget!, filesDiff)
    : isPreloadedPr
      ? prInfo
        ? `#${prInfo.number}: ${prInfo.title}`
        : "Pull Request"
      : localDiff!.description
  const error = isPreloadedPr || filesDiff ? null : localDiff!.error
  const loaded = isPreloadedPr ? preloadedComments ?? [] : loadedComments!
  const branchInfo = localBranchInfo

  // Parse diff and build tree. In file mode nothing changed, and the tree
  // should not claim otherwise — `parseDiff` reads a same-name, same-content
  // file as a modification because that is all a diff can say.
  const parsed = parseDiff(rawDiff)
  const files = sortFiles(
    filesDiff ? parsed.map((file) => ({ ...file, status: "unchanged" as const })) : parsed
  )
  const fileTree = buildFileTree(files)

  // The store is one repo's worth of comments; this view is about some of
  // them. A note on code no diff here contains has nowhere to appear and
  // nothing to say about what is on screen (spec 085).
  const comments = commentsInView(loaded, files, filesTarget !== undefined)

  // Load config and create ignore matcher
  const config = loadConfig()
  const ignoreMatcher = new IgnoreMatcher(config.ignore.patterns)

  // Initialize state (with ignore matcher)
  let state = createInitialState(files, fileTree, source, description, error, session, comments, mode, prInfo ?? null, ignoreMatcher)

  // Set branch info for local mode
  state = {
    ...state,
    fileMode: filesTarget !== undefined,
    branchInfo,
    threadPanelOpenOnly: panelFilters.openThreadsOnly,
    treeUnviewedOnly: panelFilters.unviewedFilesOnly,
  }

  const marks = await followLoadedMarks(source, loadedMarks, files, mode === "pr" ? headSha || undefined : undefined)

  // Commits for the diff range: PR mode gets them with the rest of the PR,
  // local mode enumerated them above.
  if (mode === "pr" && prInfo?.commits && prInfo.commits.length > 0) {
    state = { ...state, commits: prInfo.commits }
  } else if (localCommits) {
    state = { ...state, commits: localCommits }
  }

  // Load viewed file statuses (merge local + GitHub)
  state = loadFileStatuses(state, localViewedStatuses)

  // In PR mode, merge GitHub viewed statuses
  if (mode === "pr" && githubViewedStatuses && headSha) {
    state = updateFileStatuses(
      state,
      mergeGitHubViewedStates(state.fileStatuses, githubViewedStatuses, headSha, state.allFiles)
    )
  }

  // File mode opens on one file, and the tree opens folded except for the
  // path down to it. A repository is browsed a file at a time; listed flat
  // and expanded it is neither a tree nor anything anyone reads.
  if (filesDiff) {
    const opening = filesDiff.selected ?? files[0]?.filename ?? null
    const index = opening ? files.findIndex((file) => file.filename === opening) : -1
    state = {
      ...state,
      selectedFileIndex: index >= 0 ? index : null,
      fileTree: opening ? expandToFile(collapseTree(state.fileTree), opening) : state.fileTree,
      treeHighlightIndex: 0,
    }
  }

  const foldedFiles = [...viewedFilenames(state), ...state.ignoredFiles]

  // A rewritten branch makes "changed since the last visit" (spec 069)
  // unanswerable from commits, so it is noted rather than guessed at.
  const rebased = wasRebased(visit, prInfo?.commits ?? [], PR_COMMITS_FETCH_LIMIT)

  return { state, source, chatKey, headSha: headSha ?? "", prInfoOpenSections, savedChat, marks, visit: { watermark: visit, rebased }, foldedFiles, config }
}

/**
 * What the header says riff is showing, when it is showing files.
 *
 * The counts are there because both of them are silent otherwise: a walk
 * without ripgrep quietly includes everything, and a repo past the ceiling
 * quietly shows part of itself.
 */
function describeFiles(target: FilesTarget, files: { filenames: string[]; omitted: number; fallbackReason: string | null }): string {
  const what = target.directory
    ? `${target.path} — ${files.filenames.length} ${files.filenames.length === 1 ? "file" : "files"}`
    : target.path
  const omitted = files.omitted > 0 ? `, ${files.omitted} more not opened` : ""
  const fallback = files.fallbackReason ? ` (${files.fallbackReason})` : ""
  return what + omitted + fallback
}

/**
 * The local diff and its description, with a failure to read either surfaced
 * as state rather than thrown — riff still opens, showing the error.
 */
async function loadLocalDiff(
  target: string | undefined
): Promise<{ diff: string; description: string; error: string | null }> {
  try {
    const [diff, description] = await Promise.all([
      getLocalDiff(target),
      getDiffDescription(target),
    ])
    return { diff, description, error: null }
  } catch (err) {
    return {
      diff: "",
      description: "",
      error: err instanceof Error ? err.message : "Unknown error",
    }
  }
}

/**
 * Build a DiffLineMapping from current state
 */
export function buildLineMapping(
  state: AppState,
  options: Pick<DiffOptionsState, "wrapLines" | "alignMarkdownTables">,
  fileContent: Pick<FileContentState, "contents" | "expanded">,
  blockFolds: Pick<BlockFoldsState, "collapsed">,
  fileFolds: Pick<FileFoldsState, "collapsed">,
  rendered?: Pick<RenderedMarkdownState, "files" | "rowsFor">,
  nested?: Pick<NestedDiffState, "raw">,
  structural?: Pick<StructuralDiffState, "filesFor">,
  edits?: Pick<EditsState, "drawn">,
): DiffLineMapping {
  const mappingMode = state.selectedFileIndex === null ? "all" : "single"

  const fileContents = new Map<string, string>()
  for (const [filename, cache] of Object.entries(fileContent.contents())) {
    if (cache.newContent) {
      fileContents.set(filename, cache.newContent)
    }
  }

  // A file whose new version is still loading keeps its diff until it lands.
  const renderedFiles = new Map<string, readonly RenderedRow[]>()
  for (const filename of rendered?.files() ?? []) {
    const content = fileContents.get(filename)
    if (content !== undefined) renderedFiles.set(filename, rendered!.rowsFor(filename, content))
  }

  return new DiffLineMappingClass(state.files, mappingMode, state.selectedFileIndex ?? undefined, {
    expandedDividers: fileContent.expanded(),
    fileContents,
    collapsedFiles: fileFolds.collapsed(),
    collapsedBlocks: blockFolds.collapsed(),
    visibleFiles: filteredFilenames(state.fileTree, state.treeFilter) ?? undefined,
    outsideDiff: state.fileMode,
    renderedFiles,
    ...(nested ? { rawNestedFiles: nested.raw() } : {}),
    ...(structural ? { structuralFiles: structural.filesFor(fileContent.contents()) } : {}),
    ...(edits ? { ghostEdits: ghostEditsOf(edits.drawn()) } : {}),
    // Wrapped, the padding is worse than useless: it is the widest cell in
    // the table spent on every row, wrapping into blank lines, and the
    // column it was lining up has been broken across rows anyway.
    alignMarkdownTables: options.alignMarkdownTables() && !options.wrapLines(),
  })
}

/**
 * Set up the renderer and UI panel instances
 */
export async function initializeRenderer(): Promise<{
  renderer: Awaited<ReturnType<typeof createCliRenderer>>
  fileTreePanel: FileTreeIsland
  parses: FileParses
}> {
  // Register additional syntax highlighting parsers
  registerSyntaxParsers()

  // Initialize tree-sitter client
  const tsClient = getTreeSitterClient()
  await tsClient.initialize()

  const renderer = await createCliRenderer({
    exitOnCtrlC: true,
  })

  const fileTreePanel = createFileTreeIsland(renderer, { width: 35 })
  const parses = new FileParses()

  return { renderer, fileTreePanel, parses }
}
