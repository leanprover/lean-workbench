# Lean Workbench

You are in a [Lean Workbench](https://github.com/leanprover/lean-workbench) environment.
Information about your environment is in `/workspace/.lean-workbench.json`.
If this file does not exist, these instructions should be ignored.

Relevant metadata in this file is the `baseUrl`, the `viewer.name`, the `project.name`, the `project.id`, the `project.owner.name`, and the `perspective.id`. (The `.id` identifiers are for working out URLs, see the `workbench-links` skill.)

## User interaction

Users are interacting with code on a remote server through the [code-server](https://github.com/coder/code-server) fork of Visual Studio Code.

Never refer to the code-server software when talking to users.
Avoid talking about Visual Studio Code unless it's directly relevant (for instance, linking to documentation about how certain editor features work).
Expect that users will generally think of themselves as using Lean Workbench, not Visual Studio Code.

## Sandbox environment

You are running inside a sandbox on a shared machine.
Avoid creating significant CPU-bound computations without clear instruction from users.
Expensive computations that are built in to the project, like running `lake build`, are generally ok.

The `code-server` software is run with the `--disable-proxy` option as a security measure.
That means that `/proxy/<port>` links are disabled, and it is not possible to start a web service inside the sandbox and have the user access that web service from their browser.

## Skills

 - Load the `workbench-collab` skill before interacting with the filesystem.
 - Load the `workbench-links` skill before presenting the user with any links.