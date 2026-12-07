# Development

This document is meant for people developing the Lean workbench.
It describes how to locally run and test the workbench software.

## Prerequisites

- Docker installed and running,
  with at least 16GB memory allocated
  (in Docker Desktop, go to Settings -> Resources -> Memory).
- Node v24 or later is needed for `make container` to work

## Running the workbench server

```bash
npm clean-install # install dependencies and generate types
make dev # build and run the container in development mode
```

Open `http://workbench.localhost:3000`. You'll see the setup page.

1. Use `dev` as the initial administrator password.
1. - **Skip the OAuth section** — it's optional in dev mode.
     This is the fastest way to get a running instance.
   - **Or** [create a GitHub OAuth App](https://github.com/settings/developers)
     with callback URL `http://workbench.localhost:3000/api/auth/callback/github`.
     Enter the resulting credentials on the setup page.
1. Click **Start Setup** to seed the data volume (downloads Mathlib,
   takes 5--30 min on first run).
1. When seeding finishes, you're redirected to the landing page.

### Sandboxed development

Development can be done inside of Docker Sandbox (which lets one avoid installing Docker Desktop on OSX).
The following commands inside the `lean-workbench` directory will create a virtual machine
and allow sufficient network access:

```
sbx create shell --name workbench .
sbx policy allow network --sandbox workbench '*.docker.com:443,production.cloudfront.docker.com:443,*.docker.io:443,openvsx.eclipsecontent.org:443,electronjs.org:443,*.electronjs.org:443,fonts.googleapis.com:443,avatars.githubusercontent.com:443,github-cloud.githubusercontent.com:443,cache.mathlib.org:443,raw.githubusercontent.com:443,release-assets.githubusercontent.com:443,github.com:443,*.github.com:443,fonts.gstatic.com:443,*.lean-lang.org:443,playwright.download.prss.microsoft.com:443,nodejs.org:443,*.nodejs.com:443,deb.nodesource.com:443,*.npmjs.org:443,open-vsx.org:443,*.playwright.dev:443,checkpoint.prisma.io:443,binaries.prisma.sh:443,www.schemastore.org:443,archive.ubuntu.com:80,archive.ubuntu.com:443,ports.ubuntu.com:80,ports.ubuntu.com:443,security.ubuntu.com:80,security.ubuntu.com:443,lakecache.blob.core.windows.net:443,api.nuget.org:443,packagefeedproxy.microsoft.io:443,pkgs.dev.azure.com:443'
```

The sandbox can be started by running

```
sbx run --name workbench
```

Before running the usual dev setup, you'll need to run the following commands *inside* the sandbox.
The `WORKBENCH_PUBLISH_IP` setting is necessary to access workbench outside the sandbox,
and the `DOCKER_CACHE_DIR` ensures that the docker cache doesn't have to cross the an inefficient VM boundary.
The last two commands ensure the both the C++ toolchain needed for node-pty and the appropriate node version are in place.

```
echo 'export WORKBENCH_PUBLISH_IP=0.0.0.0' >> ~/.bashrc
echo 'export DOCKER_CACHE_DIR=lean-workbench-cache' >> ~/.bashrc
source ~/.bashrc
sudo apt-get update && sudo apt-get install -y build-essential
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - && sudo apt-get install -y nodejs
```

To access the sandboxed website from your computer,
you'll also need to run the following command *outside* the sandbox.

```
sbx ports workbench --publish 43000:3000/tcp4
```

After running the makefile targets inside the sandbox (i.e. `make dev`),
the sandboxed server will be available on the host machine at <http://workbench.localhost:43000>

The `node --watch` process for the shard manager and `tsc --watch` elsewhere won't work correctly if you're making edits outside of the VM.
Run `npm run nudge` in a separate `sbx` session if this is an issue.

## Makefile targets

| Target | What it does |
|--------|-------------|
| `make` or `make container` | Build the production-mode Docker image |
| `make serve` | Start a production-mode container |
| `make enter` | Shell into a fresh production-mode container (for debugging) |
| `make container-dev` | Build the development-mode Docker image |
| `make dev` | Start a development-mode container with the host source code mounted for HMR |
| `make test` | Run tests |

During development,
workbench data is stored in the named Docker volume `lean-workbench-data` by default.
Set the `WORKBENCH_ROOT` Makefile argument to customize this.
When developing on MacOS or Windows,
it is recommended to use a named Docker volume instead of mounting a host directory.
This is because containers run in Linux VMs,
where virtual filesystems such as virtiofs cause degraded disk IO performance
and might not support overlayfs.

## The database schema

The database schema lives in `src/prisma/schema.prisma`.
If it is changed, you'll need to use Prisma to create migrations using a temporary database.

```sh
DATABASE_URL="file:$PWD/.temp-for-migrations.db" npx prisma migrate dev
rm ./.temp-for-migrations.db
```

## Debugging

In dev mode (`make dev`),
the first VSCode server to start up will have its [extension host](https://code.visualstudio.com/api/advanced-topics/extension-host)
start a debugger on port 9229.
Use the "Attach to vscode-workbench" VSCode launch target to attach.
You can set breakpoints in the `vscode-workbench/` extension.
Note that `console.log` in the extension goes to the _renderer_, i.e., the web client.

## Resetting the data volume

The data volume is preserved on the host across development sessions,
so you don't need to re-run the setup/seeding step unless you wipe it.

To start completely fresh (wipe all projects, database, seeded packages):

```bash
make clean
```

## Architecture

![Architecture diagram](./architecture.svg)

Three processes run inside the Docker container:

1. **nginx** (background) — reverse proxy on port 3000, serving two origins.
   On the app origin it routes VS Code WebSocket/HTTP traffic to per-session code-server
   instances and sends everything else to the Next.js server.
   On the publish origin it serves built publications as static files and nothing else.

2. **Next.js server** (background) — Next.js app on port 3002.
   Handles authentication, project CRUD API, and the setup UI.

3. **Shard manager** — accessed by Next.js via a tRPC API over a Unix domain socket.
   This process dynamically spawns the code servers and collaboration servers needed for editing sessions,
   which each run inside their own bubblewrap sandbox.

This design is on an incremental path to supporting horizontal scaling by allowing multiple servers to run independent shard managers.
The shards will all connect to a single shard coordinator in the single Next.js server.

### Key paths

| Path | Purpose |
|------|---------|
| `src/instrumentation.ts` | Runs once at startup to initialize the Next.js server |
| `src/prisma/migrations/` | Numbered SQL migration files, run in order at server startup |
| `nginx.conf.template` | Reverse proxy config with dynamic per-session includes |
| `start.sh` | Container entrypoint: starts app + nginx + shard manager |
| `install.sh` | End-user installer (generates Docker Compose files) |

## Data volume layout

All persistent state lives under the `/data` directory inside the container.
Default: `lean-workbench-data` (named Docker volume) for `make dev`/`make serve`,
and `~/.lean-workbench/data/` (directory on host system) for `install.sh` deployments.

```
/data/
  config.json                   Server configuration (see `src/lib/server/config.ts`)
  shard-auth-secret             Shared secret between shard and Next, regenerated every boot

  db/
    lean-workbench.db           SQLite database (users, projects, auth config)

  elan/                         Lean version manager (shared across all sessions)
    bin/elan, bin/lean
    toolchains/
      leanprover--lean4---v4.X.Y/

  package-sets/                 Pre-built shared dependencies (admin-managed)
    mathlib-v4.X.Y/
      mathlib/
        .lake/packages/mathlib/   Source + compiled .oleans
      batteries/
        .lake/packages/batteries/
      packages.txt              List of included packages

  templates/                    Project templates (discovered at runtime)
    hello/
      metadata.json             { "name": "hello", ... }
                                (see `zTemplateMetadata` in `src/lib/server/projectTemplate.ts`)
      lean-toolchain
      lakefile.toml
      Main.lean
    mathlib-v4-X-Y/             (see `TEMPLATE_ID_RE` in `shared/shared.ts`)
      metadata.json             { "name": "...", "packageSet": "mathlib-v4.X.Y" }
      lean-toolchain
      lakefile.toml
      lake-manifest.json
      Main.lean

  publications/                 Built publications, served from the publish origin
    <publication-uuid>/         The static files nginx aliases to
      index.html

  tmp-build/
    create-template-XXUIDXX/     Scratch space for one run of a tracked command
                                (see `makeTempBuildDir` in `shared/node/index.ts`)
    publish-<project-uuid>-<kind>-XXUIDXX/
                                Scratch space for one publication build

  workspaces/                   Per-user state
    <alice-user-id>/            Better-auth 32-character alphanumeric identifier
      home/                     `$HOME` in the user's sandboxes:
        .local/share/code-server/  VS Code settings and extensions
        .config/git/config         Git identity seeded from the user's profile
      overlay-work/<project-uuid>/    overlayfs work directory
      overlay-merged/<project-uuid>/  overlayfs mount point, bound into the sandbox
                                      (see `buildProjectMount` in `projectMount.ts`)
      <project-uuid>/           Project files, and the overlayfs upper layer
        lean-toolchain
        lakefile.toml
        Main.lean
        .lake/build/            User's own build artifacts
```

Dependencies are not stored in the project directory. A project's
package sets are the lower layers of an overlayfs mount whose upper
layer is the project directory itself, so reads of `.lake/packages/`
come from `package-sets/` and writes to it land in the project
directory. Each package is stored under the package set at the
`.lake/packages/<pkg>` path it occupies in a project, so that mounting
the package directory at the project root puts it in the right place.

## Publishing

A project can produce **publications**: static sites built once from the project's
current contents and served anonymously from a separate origin at a stable URL.

### Declaring what a project publishes

A project is publishable when its root holds `workbench-publish.json`,
whose top level maps each artifact kind to that kind's configuration:

```json
{
  "verso": { "genre": "manual", "exe": "generate-book" }
}
```

A key naming an unknown kind of publication is ignored.

`verso` is the only kind implemented today
(`versoKind` in `src/lib/server/artifacts.ts`):

| Field | Meaning |
|-------|---------|
| `genre` | Verso document type, `manual` or `blog`. Decides which subdirectory of the generator's output is the site: `html-multi` for a manual, the output directory itself for a blog. |
| `exe` | Lake executable target that generates the document, i.e. the `<exe>` of `lake exe <exe>`. |


Adding a kind means adding an `ArtifactKind` and a script under `scripts/`.

### How a publication is built and served

The owner publishes from a project's **Publish** page.
The build runs in a bwrap sandbox holding the project's shared overlay mount
and a staging directory bound at `/publish/out`
(`startPublish` in `src/lib/server/publish.ts`),
and streams its output to the owner as a tracked command.
On success the site directory is swapped into `publications/<publication-id>/`
and a `publication` row is written.
A failed build leaves any existing publication exactly as it was.

Two URLs serve the same data:

```
http://pub.workbench.localhost:3000/alice/basic-book/verso/
http://pub.workbench.localhost:3000/pub/<publication-id>/
```

The former is the usual "friendly" way people are expected to link the publication.
The latter one is more like a permalink.
On the main application domain, `/<user>/<project>/view/verso` redirects to the readable URL.

### Origin Separation

Publication isolation is something we talk about as working "like how github.io works," but there's an important difference.
The [public suffix list](https://publicsuffix.org/list/) includes `github.io`, which means `alice.github.io`, `bob.github.io`, and `lean-lang.org` are treated by browsers that use this list as _equivalently different sites_.
You can't set a cookie on `github.io`, just as you can't set a cookie on `com` or `co.uk`.

The situation for Lean Workbench is more like that of Dreamwidth: `dreamwidth.org`, `alice.dreamwidth.org`, and `bob.dreamwidth.org` aren't treated as isolated sites.
All three can set cookies on the domain `dreamwidth.org`, and requests between them will share those cookies.
This is generally tenable: we're mitigating the worst of the "[cookie tossing](https://security.stackexchange.com/questions/67608/cookie-tossing-explained)" attacks with the `__Host-` cookie-name prefix.
To make this work, we must:
 - Make sure endpoints defend themselves against CSRF by checking the origin of all requests,
 - Ensure we never set `Domain=` cookies,
 - Defend against [clickjacking](https://en.wikipedia.org/wiki/Clickjacking).

### Testing origin separation

Chrome and Firefox resolve any `*.localhost` name to loopback
with no additional DNS configuration and no `/etc/hosts` entry,
and the container already publishes port 3000 on 127.0.0.1,
so the dev default works without further setup.

Generally, `localhost` is treated as a public suffix, but `workbench.localhost` is not.
Having our development application use `workbench.localhost:3000` and `*.workbench.localhost:3000` makes development work more like a production site.
(Development and production still aren't identical: production protects against session fixation with `__Host-` cookies that are unavailable when the `http:` protocol is used in dev.)

To test this:

1. Log in at `http://workbench.localhost:3000`,
   open a project whose root has a `workbench-publish.json`,
   and publish it from its **Publish** page.
2. Open `http://pub.workbench.localhost:3000/alice/basic-book/verso/`.
   It renders while logged out, and in a browser that has never authenticated,
   as does its `/pub/<publication-id>/` form.
3. In devtools, confirm no better-auth session cookie is sent to `pub.workbench.localhost`.
   This holds because better-auth's cookies are host-only.
   Assert it rather than assuming it:
   a cookie set with `Domain=workbench.localhost` *would* reach `pub.workbench.localhost`,
   and that would be a cookie attribute bug rather than a failure of this design.
4. `http://pub.workbench.localhost:3000/` and `http://pub.workbench.localhost:3000/api/pub-route/resolve` 404.
   So does `http://pub.workbench.localhost:3000/api/auth/session`,
   though only after a redirect to its trailing-slash form:
   any three-segment path is treated as a publication reference,
   and the redirect to the directory form happens in nginx's rewrite phase,
   before resolution in the access phase.
5. `http://workbench.localhost:3000/alice/basic-book/view/verso` redirects to the publish origin.

## App views

A project can declare an `app` view in `workbench-publish.json`:
a directory of static files that becomes a page backed by a Lean language server on the project.

```json
{ "app": { "dir": "web", "lakeRoot": "." } }
```

`/<user>/<project>/view/app` sends each viewer to their own *perspective origin*,
`http://<perspective-id>.view.workbench.localhost:3000/`,
whose subdomain is derived from the project and the viewer
(`src/lib/server/perspective.ts`, `nginx-view.conf.template`).
On that origin the page can use

- `/` and below: the files in `dir`;
- `/_workbench.json`: `{ "rootUri": … }`, where `lake serve` sees `lakeRoot`;
- `/_lsp`: a WebSocket to the viewer's `lake serve`, one JSON-RPC message per frame.

`lake serve` runs in `lakeRoot` with the project read-only and no network,
so whatever the page imports must already be built.
An executable `workbench-build` at the project root builds it in place:
the publish page's **Build** button runs it in the owner's sandbox,
and when it succeeds, every Lean server on the app closes its page's socket with code 4001,
so a reload starts a fresh one against the new build
(`startAppBuild` in `src/lib/server/publish.ts`).

### Testing app views

Paste `doc/examples/app/` into a project made from the basic template
as its README says, keeping `workbench-build` executable,
and log in at `http://workbench.localhost:3000` as the project's owner.
On the publish page (⚙ → **Publish**), the App entry's **Build** succeeds.

1. The project list shows an **App** link beside the project.
   It lands on the perspective origin with no token in the address bar,
   and checking `#check double 21` shows `double 21 : Nat`.
2. In devtools, no better-auth session cookie is sent to the perspective origin.
3. Revisiting the `/_auth?token=…` URL from history says the link has expired.
   A private window opened straight at the perspective origin
   gets the page saying to open the app from the workbench.
4. Make the project public and open its app as another user:
   the perspective origin differs from the owner's.
   Make it private again: that user's open app disconnects with code 4002,
   and their next request is refused within a few seconds.
5. Signing out of the workbench ends the perspective within a few seconds.
6. `#eval IO.FS.writeFile "x" ""` fails, and the project gains no file `x`.
7. Opening the app in a second tab disconnects the first with code 4000.
8. In devtools on another origin, `new WebSocket('ws://<perspective origin>/_lsp')`
   is refused, since its `Origin` is not the perspective's.
9. Change `greet` in `Hello.lean` and press **Build** with the app open:
   the app's socket closes with code 4001,
   and after a reload `#eval greet "Alex"` shows the new output.
10. Remove the execute bit from `workbench-build` (`chmod -x`):
    the App entry says to add an executable script and offers no **Build** button.

---

## Security considerations

Docker is used for convenience of deployment, not principally as a security boundary.
Bubblewrap is the mechanism by which we isolate users from one another.
Each user session runs in a `bwrap` sandbox with:

- **User namespace isolation** (`--unshare-user`, `--unshare-pid`,
  `--unshare-uts`, `--unshare-cgroup`). UID/GID are remapped to
  1000 inside the sandbox.
- **Read-only system mounts** (`/usr`, `/lib`, `/bin`, `/etc`).
- **Read-only Lean toolchain** (elan read-only bound at its own path, with
  `ELAN_HOME` and `PATH` pointing there).
- **Copy-on-write overlays** for shared packages. Reads come from
  admin-managed package-set directories; writes go to the user's own
  project directory, which is the overlay's upper layer. The overlay is
  mounted outside the sandbox and bound into it. Package-set files are
  root-owned on the host for overlayfs copy-up to work correctly inside
  the user namespace.
- **Writable workspace** for the user's project files.
- Network is **not** currently isolated (`code-server` needs internet access)

The Docker container runs with `--cap-add SYS_ADMIN` and relaxed seccomp/apparmor settings
because bwrap needs these capabilities to create user namespaces and overlay mounts.

Publications are public by construction, so nothing authenticates a request for one.
They are served from their own origin, which is what keeps a published document
from reaching a logged-in session's cookies or storage.
`Content-Security-Policy: sandbox` is deliberately not set on them, unlike on `/_file/`:
an opaque origin would break a document's own `fetch` of its search index and data files.
What that leaves is publication-to-publication:
all publications share one origin, so one document's scripts can reach another's
`localStorage` and set cookies the other will see.
Serving each publication from `<publication-id>.pub.<host>` would close that,
at the cost of wildcard DNS and a wildcard certificate.

## Releases
Pushing a Git tag matching `v*` (e.g. `v0.1.0`) triggers the
[release workflow](.github/workflows/release.yml), which runs the
test suite and then builds and pushes a Docker image to
`ghcr.io/leanprover/lean-workbench` with semver-derived tags.
