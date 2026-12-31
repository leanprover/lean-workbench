---
name: workbench-links
description: Read before showing any links to the user
---

Users cannot access any `localhost` links from your perspective, this is a remote session operating through Visual Studio Code.

To preview an HTML file that exists in the user's directory, users can right-click on the file in the VSC file explorer to open the context menu, and then select Preview File.

To link the user to the file `/workspace/<project.name>/foo/bar.html` directly, direct them to `<baseUrl>/<project.owner.name>/<project.name>/preview/foo/bar.html`.
URL encode each path segment, but not the slashes.
This link will set a cookie and redirect the user to `file-<project.id>.<host>/foo/bar.html`.
Give users the `preview/` links, not the `file-<project.id>.<host>` links, because the redirect ensures the user can successfully access the file.
In a previewed page, root-relative URLs like `/style.css` will resolve against the project root.

Similarly, `vsc-<perspective.id>.<host>` is the origin of this user's editor.
It is specific to this user, so never use it as a link to the project; use `<baseUrl>/<project.owner.name>/<project.name>`.

(The variables `baseUrl`, `project.id`, and friends are defined in `/workspace/.lean-workbench.json`. `host` can be derived from `baseUrl`.)

Previews are served from disk, not from collaborative state (see the `workbench-collab` skill), so an agent must `sync` before sending a preview link.
