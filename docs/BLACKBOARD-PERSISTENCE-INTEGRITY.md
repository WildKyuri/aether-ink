# Blackboard persistence integrity

Date: 2026-11-27  
Status: installed; manual vault validation pending

## Scope

This change hardens persistence for existing `.blackboard` documents. It does not alter the file
format, Ollama, `glm-ocr:q8_0`, PDF-to-MD, drawing tools, toolbar behavior, shortcuts, Cornell
guides or OCR behavior.

The protected surfaces are:

- standalone Blackboard views;
- Markdown embeds;
- Canvas nodes;
- concurrent surfaces showing the same drawing;
- view reuse when one Obsidian leaf opens a different drawing;
- rename, delete, close, suspend and plugin reload lifecycles.

## Incident backup

The verified pre-change backup is:

```text
/mnt/Files/Dev/obsidian-develops/Caelestia-Ink-backups/20261127-224552-persistence-incident
```

It contains the source commit/worktree, installed plugin, plugin data and the three active
Blackboard documents. `sha256sum -c SHA256SUMS` passed before implementation.

No active Blackboard document was modified during development. A byte comparison against the
backup passed for:

- `Blackboard/Lindsay.blackboard`;
- `Blackboard/Road map.blackboard`;
- `Blackboard/Termodinamica/Presion.blackboard`.

## Confirmed failure modes

| Severity | Failure | Cause | Protection |
| --- | --- | --- | --- |
| Critical | Content from file B could be written into file A | a reused `BlackboardView` kept the previous store handle | release and rebind by entry/path before loading the next file |
| Critical | Two canonical entries could exist for one path | concurrent `acquire()` calls loaded independently | one deduplicated in-flight load per path |
| Critical | A reopened surface could load stale disk bytes | the final handle was removed while its save was still running | retain the entry until its write settles |
| Critical | Older writes could finish after newer writes | repository writes were concurrent and unordered | one serialized/coalescing writer per entry |
| Critical | A rename could recreate or target the former path | the store did not migrate its entry | rebind immediately to the new path; retry an in-flight old-path write at the destination |
| Critical | A delayed save could resurrect a deleted drawing | repository `save()` created missing paths | store saves always use `create: false`; discarded entries and handles become inert |
| Critical | Empty or corrupt bytes could replace valid canonical strokes | deserialization converted failures into an empty fallback | corrupt/filtered input is read-only; suspicious raw empty reconciliation is rejected |
| High | The last edit could be lost on close or suspend | `flushAll()`, release and close did not await completion | awaitable per-path/global flushes; visibility and page-hide force checkpoints |
| High | Concurrent external reads could apply out of order | `modify` handlers had no ordering token | monotonic reconciliation token per path |
| High | External content could overwrite unsaved local strokes | reconciliation did not distinguish dirty state | reject and notify on local/external conflict |
| High | A resolved write could still contain different bytes | no read-after-write check | exact readback at checkpoints |

## Persistence model

`DocumentStore` owns one entry per open drawing. A handle points to the entry, not to a copied
path string. Renaming the entry therefore updates every live surface without changing document
identity.

For each entry:

1. commits replace the canonical in-memory file and increment its revision;
2. a 250 ms debounce coalesces rapid edits;
3. only one repository write runs at a time;
4. commits made during a write are coalesced into the next write;
5. the final release forces a checkpoint and retains the entry until completion;
6. a missing destination is an error, never an instruction to create a file;
7. save failures retry at bounded intervals up to five times and then produce a persistent notice.

`flushAll()` and `flushPath()` resolve after pending writes and retries settle. The plugin starts a
global flush on document hiding, page hide and unload. Obsidian does not provide an awaitable
plugin-unload callback, so unload can initiate but cannot synchronously guarantee completion.

## Validation and empty-content policy

`deserialize()` distinguishes:

- raw empty/whitespace input;
- invalid JSON;
- invalid top-level structure;
- valid files containing malformed strokes;
- supported and newer file versions.

Invalid JSON, invalid structure, newer versions and files with filtered malformed strokes are
read-only. Filtering remains available for display, but the filtered result cannot be saved over
the source.

Reconciliation rejects:

- unreadable or read-only content;
- raw empty content when the canonical drawing contains strokes;
- external changes while local content is dirty or being written;
- stale results from an older concurrent read.

A deliberately cleared, valid `.blackboard` JSON document remains compatible and can reconcile;
only suspicious zero-length/whitespace bytes are blocked.

## Recovery snapshots

`RecoveryStore` writes two alternating slots per drawing under:

```text
.obsidian/plugins/blackboard/recovery/
```

Snapshots are outside the user drawing tree and contain the original vault path, timestamp and
serialized content. A stable key names each pair; the embedded path prevents a key collision from
being applied to another drawing.

Checkpoint policy:

- first persisted revision;
- at most once per 30 seconds during continuous editing;
- final surface release;
- explicit global/path flush on close or suspension.

If disk content is empty or unreadable and a valid non-empty snapshot exists, the snapshot opens
read-only. A permanent Obsidian notice explains the recovery and requires an explicit
**Guardar versión recuperada** action before any writeback. Deleting a drawing removes its
snapshot slots so a later file reusing the path cannot inherit stale content.

Snapshots are bounded recovery aids, not a transactional filesystem or an `fsync` guarantee.
They reduce process-crash loss, but behavior under abrupt operating-system power loss remains
platform/filesystem dependent and requires manual validation.

## Read-after-write verification

At checkpoints, `ObsidianDrawingRepository.verify()` reads the file and compares the exact bytes
with the serialized revision. A mismatch is terminal for that write cycle:

- the plugin does not overwrite again automatically;
- canonical content remains in memory;
- the user receives a persistent save-failure notice;
- the file can be inspected before deciding how to recover.

Normal debounced writes between checkpoints avoid the extra multi-megabyte read, preserving input
and rendering performance.

## Compatibility

- File format remains version 3; no migration is required.
- Existing files without recovery data load normally.
- Existing repository callers may still create files through `save()` when they do not pass
  `create: false`; only `DocumentStore` forbids recreation.
- Recovery data does not alter `.blackboard` JSON.
- No user drawing is automatically restored, deleted or rewritten.

## Automated regression coverage

`test/persistence-integrity.test.ts` covers:

- concurrent acquire deduplication;
- reopen during an in-flight write;
- strict write ordering and coalescing;
- missing-file non-creation and bounded retries;
- pending and in-flight rename races;
- empty/corrupt external content;
- ordered external reconciliation;
- local/external conflicts;
- awaitable flush completion;
- read-after-write mismatch;
- read-only corrupt files;
- explicit snapshot recovery;
- preference for a readable disk copy over an older snapshot.

Additional tests cover same-leaf view reuse and repository non-resurrection/readback behavior.

Latest complete automated result before documentation:

```text
Node.js: 24.22.3
Typecheck: passed
ESLint: 0 errors, 12 inherited warnings
Vitest: 911 passed in 41 files
Production build: passed
```

`npm run scan` still reports 12 pre-existing bare `document.` identifiers in recognition code;
the persistence change introduced none. CSS `!important` count remains zero.

## Candidate and installation

The candidate was installed on 2026-11-27. No remote branch was changed.

```text
Base implementation commit: 602c1f7ea143133554a9f2de4a1a5de07046713b
Final code commit: 267e2911bc4d5135eb2e8b41579a03d87c59a2b4
Candidate backup: /mnt/Files/Dev/obsidian-develops/Caelestia-Ink-backups/20261127-230830-persistence-integrity-candidate
main.js SHA-256: d8cacbf748426594a3ba1dcd374ea1c332edd41fa40b1bfc34d0a80aab85b7d0
styles.css SHA-256: 866b41c113a1a5573438801f3f52e8a49db359e865d3cb4ee9fbf770ad7b847c
manifest.json SHA-256: 0e2d5d26b85e80b68eaadc2ca16823f837b8f2609bdea403adaa8761da688ec5
```

The earlier `20261127-230529-persistence-integrity-candidate` backup is retained but superseded:
it predates the regression that preserves a forced checkpoint requested during an active write.

Controlled installation:

```text
Previous installed main.js: 47f031f0fa188b10978cbddf10b2326eb944bd0bae67420581b2335c6973fddc
Installed main.js: d8cacbf748426594a3ba1dcd374ea1c332edd41fa40b1bfc34d0a80aab85b7d0
Immediate backup: /mnt/Files/Dev/obsidian-develops/Caelestia-Ink-backups/20261127-231744-before-persistence-integrity-install
```

Obsidian was confirmed closed. Only `.obsidian/plugins/blackboard/main.js` was replaced, using a
temporary file in the same directory, SHA-256 verification, `sync`, and a same-filesystem rename.
`styles.css`, `manifest.json`, `data.json`, hotkeys, PDF-to-MD and all Blackboard documents were
preserved. The backup contains 35 files and its `SHA256SUMS` verification passed.

The first installation command was safely cancelled before writing because its process guard
matched its own shell command. The corrected guard required an Electron executable plus Obsidian's
`app.asar`; installation then completed. No partial `main.js` was exposed.

Manual validation remains pending in a disposable vault and, only after explicit authorization,
in the principal vault:

1. rapid switching among different drawings in one leaf;
2. the same drawing in standalone, Markdown and Canvas surfaces;
3. close immediately after a stroke;
4. rename with a save pending;
5. app background/suspend and session restoration;
6. simulated malformed/empty copies and explicit recovery confirmation;
7. performance with multi-megabyte drawings;
8. abrupt process termination; operating-system power loss is not performed automatically.

### Partial user validation

On 2026-11-28 the user reported the installed candidate functional during current testing. After a
system restart, `Ctrl+Z` did not respond on the first Obsidian launch but worked after closing and
opening Obsidian again. The installed `main.js` still matched the candidate SHA-256; the most likely
cause was plugin synchronization replacing files after the first process had already loaded its
JavaScript. This was not reproduced as a code defect.

The complete manual matrix above remains pending. Undo history is session-local and is not expected
to survive an Obsidian restart.
