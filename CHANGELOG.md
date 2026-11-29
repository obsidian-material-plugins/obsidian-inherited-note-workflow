# Changelog

## 0.1.0

- Skip automatic new-note initialization when Obsidian first sees a populated
  Markdown file, including files moved into a folder through the filesystem.

- Keep the automatic date prefix when confirming Obsidian's new-note filename
  dialog. Let unique notes use Obsidian's filename editor when a template
  supplies a separate display title.

- Remove excessive blank space in narrow native settings rows by bundling the
  reviewed Material Plugins UI 0.1.1-preview.4 presentation update.

- Recognize ordinary date-only filenames when a unique-note time suffix is set;
  retain present filename times and reject repeated date/time fields before creation.

- Read only the current configuration-directory filename record. Keep standalone index defaults, reject invalid current records, and leave old root files untouched. Use only the canonical add-date-to-new-notes key. Remove previous-settings transfer screens and imports.

- Honor Date Manager formatting, timezones and numeric timestamps while preserving typed creation provenance and external edits.

- Preserve local settings-note filenames and bodies when they enable inherited
  prefixes or templates; apply those rules only to ordinary new notes.

- Initial standalone Inherited Note Workflow implementation with current settings-note discovery.
- Optional API v1 service ownership with independent current settings.
