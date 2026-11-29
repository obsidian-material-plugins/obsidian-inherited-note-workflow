# Inherited Note Workflow

Create notes with inherited templates and date prefixes while preserving authored timestamps.

Available for desktop Obsidian 1.13.0 and later. See the
[Community Directory listing](https://community.obsidian.md/plugins/inherited-note-workflow).

It works independently and may negotiate companion-integration/v1 with Quartz Workspace Sync.
The coordinator must support that API before both plugins can run together; incompatible enabled coordinators pause this plugin.
No plugin is installed, enabled, or configured automatically.

Markdown under `assets/exercises/` belongs to exercise projects. Workflow never
adds templates, timestamps, titles or date-format renames there, even if it looks
like a normal note or a folder settings note. Configure any independent Folder
Notes and Date Manager exclusions separately when using them with Exerciser;
Workflow does not change their preferences.

## Shared settings

Read only plugin-settings.json in the vault configuration directory. Use index.md when it is absent; invalid or unsupported current records pause settings-note features. Old root records are left untouched. Loading creates no record or default properties.

Use the global settings note for template-date-format, add-date-to-new-notes, and new-note-template. Local notes inherit missing values and use the same add-date-to-new-notes key; only that canonical key controls date prefixes. Invalid values pause the date prefix. Authored timestamps survive startup and renames; only proven workflow-owned values may follow filename changes. Templates never import timestamps.

Settings notes keep their filenames and bodies when they enable a prefix or
template. Ordinary note creation runs date seeding, prefixing, and template
application as one transaction before requesting an ordering refresh. The
automatic transaction starts only when Obsidian first reports an empty file.
Populated Markdown brought in through the filesystem keeps its existing
filename and content. Workflow focuses the native filename surface only when
it still shows the actual filename, preserving authored display titles.
Workflow reads Date Manager's configured timestamp keys and format.

## Workflow settings home

The settings page shows the active folder, effective template, date-prefix
choice and global filename date format with their exact source notes. Missing
local properties inherit; an empty template string deliberately stops inheritance.
Invalid nearest values are reported without falling through to another source.
Global and local note navigation stays available while workflow writes are paused.
Missing notes are described without creating them.

Valid time-suffix edits save immediately; invalid drafts keep the last saved
suffix and a persistent inline error. The next unique filename uses the same
collision-aware plan as the command. Ordinary Markdown creation runs automatically;
the unique-note command and ribbon remain direct actions. Optional helpers retain
their own settings and responsibilities.

The native presentation package is independently bundled from a pinned reviewed
archive; see [provenance](vendor/obsidian-ui-provenance.json). It is not a runtime
plugin dependency.

## Automatic filename dates

After a valid global date format has been established, changing it automatically
renames matching dated Markdown filenames, including after an offline edit.
Settings notes and templates are excluded. Missing or invalid formats never
start a batch. The filename format uses filename-safe Moment-style tokens;
Date Manager timestamps use its separate date-fns grammar and timezone.
An optional time suffix still permits ordinary date-only filenames. A filename's
present time is used; a date-only name retains the existing timestamp's time.
Formats must use one token per date or time field, including across a unique
note's global format and optional suffix.

Workflow saves the exact path plan before renaming. Settings show renamed,
blocked, failed, skipped and pending paths; occupied destinations are never
overwritten. The established baseline advances only when no unfinished paths
remain. Move an occupying file or correct the reported failure, then use
**Retry unfinished filenames**. Reload resumes that same plan, preserving completed
paths even when old and new date grammars overlap. If the global format changes
again during an unfinished batch, restore the batch’s target format before
retrying. A moved or removed source is reported as skipped, without claiming a
rename. Authored timestamps and note bodies remain intact; no repair is implied.

Repeated unique-note submissions share a pending creation. A changed settings
page destination is rechecked before writing. If a note was created but its setup
failed, the error names that note so it can be finished without accidental retry
copies. Direct command and ribbon actions stay immediate.

## Development

Requires Node 22.15 or newer. Run npm ci, npm run check, and npm run build. Install development assets main.js, manifest.json, and styles.css into a disposable vault under the inherited-note-workflow plugin folder. No coordinator or sibling checkout is required for tests. Run npm run check:standalone for an offline locked install, full checks and a reproducible three-asset build outside the workspace.

Initial functionality is extracted from [Quartz Workspace Sync](https://github.com/obsidian-material-plugins/obsidian-root-books-workspace) under 0BSD. The implementations and releases remain independent.

Timestamp initialization honors Date Manager's configured timezone and full
date format, including numeric Unix seconds/milliseconds when number output is
enabled. Numeric provenance stays numeric; an externally changed value or value
type relinquishes ownership. Filename dates use their separate filename format.

Bundled dependencies retain their copyright and license texts in `main.js` and
in [Third-party notices](THIRD_PARTY_NOTICES.md).

Settings-note filenames are read-only here. Book Settings owns filename edits; Workflow stores only current workflow preferences and typed timestamp provenance.
