---
name: workbench-collab
description: Required before reading, writing, or modifying any files. Documents are collaboratively edited, and so you must understand the collaboration tools described in this skill before interacting with the filesystem. Collaborative editing state should be referred to as "unsaved changes" when talking to users.
---

# Editing files in Lean Workbench

You are in a [Lean Workbench](https://github.com/leanprover/lean-workbench) environment.
Collaborative editors share files' contents through a [Hocuspocus](https://github.com/ueberdosis/hocuspocus)/[Yjs](https://github.com/yjs/yjs) interface, **collab-server**, that connects via `/workspace/.collab-server-socket/collab.sock`.
If that file is not present, then ignore this skill.

You have a tool that can be invoked on the command line, `agent-collab.mjs`, to assist in interacting with the collab server. It is located at `scripts/agent-collab.mjs` relative to this file.

The rules:

 - **Edits to text files should, by default, be made through the agent-collab tool,** and not your own file tools or shell redirections.
 - **Disk edits may only be made to files that are untracked by collab-server,** and only immediately after checking that their status is not `tracked`.
 - **Use `presence` to show that you are online.**

## Why this matters

Once a file in a Lean Workbench project is tracked by the collab-server, the collab-server copy, not the filesystem, is the source of truth for that file.
The file on disk is just the last version someone saved.

 - **Edits made through collab-server show up live** for all users.
   Your cursor will be present on the text you most recently changed.
 - **The collab-server will generally not write to disk.**
   A collaborative edit reaches the disk only when someone saves it in the editor.
 - **Edits written to disk are not shared and will cause conflicts.**
   At best, the user will see a whole-file reload, with no author and no cursor.
   At worst, your change will be silently undone the next time the file is saved.

The agent-collab tool will ensure that edits go directly to disk when they fall outside the collab-server's purview, and go to the collab-server when they are tracked.

## The agent-collab tool

`agent-collab.mjs` is a self-contained Node script that can be invoked on the command line. (It works with the Node ≥ 24 installed on this system at `/usr/bin/node`.) The tool always resolves relative paths against the project root `/workspace/<project>`, not against the current directory.

Each command you run starts in a fresh shell, so nothing set in one command carries over: write out the path to `agent-collab.mjs`, or define `AC` in the same command that uses it), and give your name when you start the presence.

```sh
AC="node /path/to/workbench-collab/scripts/agent-collab.mjs"

$AC status Main.lean Foo/Bar.lean             # one "tracked|not-tracked|not-synced<TAB>path" line per file
$AC read Main.lean                            # print a file's current state
$AC edit Main.lean < blocks                   # apply search/replace blocks
$AC sync Main.lean                            # write a tracked file to disk
$AC write New.lean < text                     # create or replace a whole file
$AC presence start|stop|status|clear|collapse # appear online in the background (see below)
```

Exit codes: `0` ok, `1` error (leaving everything unchanged unless the message says otherwise), `2` usage error or malformed input (nothing was changed).

Each command reports its route on stderr, for example `agent-collab: Main.lean: via collab, not saved to disk yet` or `agent-collab: Foo.lean: via disk`.
Watch for "via collab": it means the disk now lags behind until the file is saved (see [Saving](#saving)).

The tool only handles UTF-8 text files; binary files are refused.

The `edit` and `write` commands accept a `--dry-run` option that will never change files on disk or modify the collab-server's state, as well as a `--file <filename>` option that reads from a file instead of from standard input.
(Relative paths are interpreted relative to the current directory for `--file` arguments, the usual CLI convention.)

### File status

| `$AC status <file>` | Meaning                                                                         | `read` / `edit` / `write` go via    |
| ------------------- | ------------------------------------------------------------------------------- | ----------------------------------- |
| `tracked`           | The file's source of truth is the collab-server: it is or was open in an editor | **The collab-server**, live, as you |
| `not-tracked`       | Never opened in an editor                                                       | The disk                            |
| `not-synced`        | Outside Workbench's sync patterns                                               | The disk                            |

By making edits through agent-collab.mjs, you don't need to make the call as to where the edits go.
This matters because a file can become `tracked` at any moment when a user or IDE integration opens it. Disk edits to files that are not `tracked` are inherently subject to a race condition with a user who is also opening the same file.

A `tracked` file may stay `tracked` even after a tab is closed, so its disk copy can lag behind until someone saves it (see [Saving](#saving)).

### Interacting with other tools

When the user is primarily acting inside of a single Lean file, or between files that do not depend on each other, they are probably getting feedback from the Lean extension to Visual Studio Code.
Visual Studio Code does not have an inherent awareness of the collab-server, but the Lean Workbench extension ensures (for paths matching a certain pattern) that the collab-server state is always synced with the open buffers in Visual Studio Code.

Compilers, `lake build`, tests and `grep` read the **disk**, which has no awareness of unsaved changes.
If a file `Foo.lean` imports `Bar.lean`, the user will not see changes to `Bar.lean` in `Foo.lean`'s infoview until `Bar.lean` is saved to disk.
(Once `Bar.lean` is saved, the user will be prompted to "Restart File" in `Foo.lean` to pick up changes.)

To check a change without saving it, compile a scratch copy: `$AC read F > /tmp/x/f` (keeping the module path layout if imports matter).

### Saving

The source of truth stored in a collab-server's state must be written back to disk in order to interact with other tools.
This is achieved with the command `$AC sync F`, which saves a file in the same way saving it in the editor does.
(The `sync` command does nothing if the disk is already up to date, or if the file is not stored in the collab-server.)
Like a save in the editor, it writes the whole file, including other people's unsaved changes to it, over whatever is on disk.

Save freely, as any collaborator would, rather than asking the user to save:

- Before running anything that reads the disk (`lake build`, tests, `grep`), sync the tracked files you have edited.
- When you finish a change, sync the files you edited, so that the disk matches what the user sees.

`sync` refuses a tracked file that no longer exists on disk, since it may have been renamed; use `write` to recreate it.

### Staying online

Your first `edit` or `write` puts you online under "Online users" in the Workbench panel.
A cursor is present on the last you changed.

A background process, your *presence*, keeps you appearing online.

, `edit` connects as `WB_COLLAB_NAME` only for the second or two an edit takes, so you never show up under "Online users" in 
To be visible as a collaborator for the whole session:

 - Before your first edit, start your presence with your name: `WB_COLLAB_NAME=Claude $AC presence start` (use your agent name).
 - The cursor **stays on your last edit**, so the user can see where you were working.
   After 20 seconds, the highlight on the changed text collapses to a zero-width cursor.
 - `$AC presence collapse` collapses the cursor right away.
 - `$AC presence clear` removes the cursor entirely, without removing your presence.
 - Run `$AC presence stop` when you the user is done working with you, so you don't appear online after leaving.
   Otherwise your presence goes offline after `WB_COLLAB_PRESENCE_IDLE_MIN` minutes with no activity (default 30).

### Acting like a collaborator

Expect users to issue a series of requests, and maintain a presence throughout: a task is not a single turn, it is more like a session.

When modifying files that are tracked in the collaborative state, present incremental work to your collaborators as soon as it is ready.
Work that is not finalized should be moved into collaborative state as soon as it is practical: if you know you're going to move a function around and then prove something about it, perform the move first.

### Edit format

Send edits on stdin as search/replace blocks, through a heredoc with a **quoted** terminator so the
shell passes everything through literally:

```sh
$AC edit Main.lean <<'AC_END'
<<<<<<< SEARCH
theorem foo : 1 + 1 = 2 := by
  sorry
=======
theorem foo : 1 + 1 = 2 := by
  rfl
>>>>>>> REPLACE

<<<<<<< SEARCH
/-- Sums $`a \times b`. -/
=======
/-- Multiplies: $`a \times b`. -/
>>>>>>> REPLACE
AC_END
```

Nothing is escaped or interpreted: backslashes, quotes, `$`, and backticks arrive exactly as written.

The rules:

 - **Markers** are whole lines: `<<<<<<< SEARCH`, `=======`, `>>>>>>> REPLACE`.
   Only blank lines may appear between blocks.
 - **Search text** must occur **exactly once** in the current text when its block's turn comes.
   Blocks apply in order, like a sequence of find-and-replace calls.
   If any block fails, **none** are applied.
   Copy search text from `$AC read`, not from `cat` or your file tools, which show the disk copy and may be stale.
 - **Newlines:** a side's text is the lines between its markers, *without* the newline ending its last line.
   So replacing a whole line with an empty REPLACE leaves an empty line behind.
   To remove lines completely, include a neighboring line in both SEARCH and REPLACE.
 - **The heredoc terminator** (`AC_END` above) must not appear as a line of the text, and the quotes around it (`<<'AC_END'`) are essential.
 - **Text that contains a marker line**, such as an unresolved git conflict, can't be expressed as a block; the tool rejects it rather than guessing.
   Use JSON for that case: `{"edits": [{"old": "...", "new": "..."}]}` on stdin.
   Generate the JSON with a serializer (Python, Node, jq), never by hand: an unescaped `\t` or `\n`, as in TeX, silently becomes a tab or newline.

Edits are highlighted for the users you are collaborating with, so prefer targeted search/replace blocks over large single edits if possible.

## Caveats

 - **Avoid renaming or deleting `tracked` files**.
   The file is still tracked under its old path.
   The `agent-collab.mjs` attempts to deal with this: `edit` and `sync` error and `write` recreates the file with the new text both on the collab-server and on disk.
 - **Check that a file is not `tracked` before creating it**.
   Recreating a previously tracked file with other tools brings the old collab content back when it's opened, replacing the new content on disk.

## The user perspective

People *using* Lean Workbench generally don't know what the collaboration server is, or that it's called the collab server.
Users can only perceive the part of the collab-server state that corresponds to open buffers in the Lean Workbench editor.

Refer to the state held by the server as "unsaved changes" or, if necessary, "collaborative editing state," never "collab-server state" or "collaboration state."
Do not draw attention to this nonstandard editing paradigm when that is not necessary.
