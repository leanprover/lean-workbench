---
name: workbench-links
description: Read before showing any links to the user
---

Users cannot access any `localhost` links from your perspective, this is a remote session operating through Visual Studio Code.

To preview an HTML file that exists in the user's directory, users can right-click on the file in the VSC file explorer to open the context menu, and then select Preview File.

To link the user to the file `/workspace/<project.name>/foo/bar.html` directly, direct them to `<baseUrl>/<project.owner.name>/<project.name>/preview/foo/bar.html`.
URL encode each path segment, but not the slashes.
(The variables `baseUrl` and friends are defined in `/workspace/.lean-workbench.json`.)

Previews are served from disk, not from collaborative state (see the `workbench-collab` skill), so an agent must `sync` before sending a preview link.
