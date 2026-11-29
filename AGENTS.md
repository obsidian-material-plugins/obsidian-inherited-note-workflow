# Inherited Note Workflow

This independent Obsidian plugin remains useful without Quartz Workspace Sync.
Read README.md and the versioned contracts before changing data semantics.
Keep manifest ID inherited-note-workflow, package obsidian-inherited-note-workflow, and release assets consistent.
Use only API v1 for optional coordinator handoff; stop and drain replaced provider instances before replacements start. No coordinator fallback or settings/provenance transfer.
Never create a filename record or fill existing note defaults on load. Preserve unrelated authored values. Read only the current configuration-directory filename record; old root records are inert.
Keep fixtures portable and tests standalone; never require sibling checkouts.
Treat `assets/exercises/` as Exerciser-owned project source, including Markdown.
Exclude it from creation templates/prefixes, timestamp seeds/synchronization,
folder-note titles and automatic filename batches. Do not configure other
plugins' exclusions as a side effect of Workflow loading or running.
Run npm ci, npm run check, npm run build, and whitespace checks before publication.
Preserve the published Community Directory mapping. Obtain user authorization
before changing a remote, pushing, or releasing.

Use Date Manager's date-fns grammar, timezone and numeric-output setting for
initial timestamps. Preserve both textual and finite numeric provenance; compare
types exactly, retain authored values, and never use filename-format grammar to
format stored timestamps. Invalid configurations must not write partial values.
An optional filename time suffix must not prevent recognizing ordinary date-only
names. Preserve present filename time and otherwise retain the timestamp's time.
Reject repeated date/time fields, including different-width tokens for one field;
unique-note generation must validate the combined date/suffix before any create.
Ordinary creation can already have Obsidian's filename prompt open. Retain the
automatic prefix in the matching focused prompt without opening a second dialog.
Only queue automatic initialization when the create event reports an empty file.
Unique creation may request the host filename editor when the inline title shows
a frontmatter alias. Preserve the authored title and fence focus to the active file.

# Bundled dependency notices

The build embeds THIRD_PARTY_NOTICES.md in main.js so standalone installed copies
retain runtime dependency copyright/license texts. Refresh those notices when
the bundled dependency graph or versions change.
