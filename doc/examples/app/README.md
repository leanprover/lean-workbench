# App view example project

A project whose `app` view is a page of plain JavaScript
that runs Lean commands against the project's own library.
Paste these files into a project made from the basic template,
replacing its `lakefile.toml`, and keep that project's `lean-toolchain`.

- `Hello.lean` is the library the page imports.
- `web/index.html` is the whole app.
  It reads `/_workbench.json`, connects to `/_lsp`,
  and opens a scratch document of `import Hello` followed by the commands you enter,
  showing the diagnostics Lean publishes for it.
- `workbench-publish.json` declares the `app` view, served from `web/`.

The app's Lean server sees the project read-only, so it cannot build anything:
run `lake build` in the editor's terminal first,
and again after changing `Hello.lean`.
Then open the project's **App** link from your project list.
