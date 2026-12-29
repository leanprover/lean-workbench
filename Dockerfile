# syntax=docker/dockerfile:1

# --- base image: Node.js installation shared between builders and runners --
FROM buildpack-deps:26.04-curl AS base
# Should match code-server/.node-version, checked out at CODE_SERVER_VERSION.
ARG NODE_VERSION="24.22.1"
RUN curl -sSfL https://deb.nodesource.com/setup_24.x | bash - \
    && apt-get update \
    && apt-get install -y --no-install-recommends "nodejs=${NODE_VERSION}-1nodesource1" \
    && rm -rf /var/lib/apt/lists/*

# --- code-server builder: build code-server with our patches ---
FROM base AS builder-code-server

# Build prerequisites (see code-server/docs/CONTRIBUTING.md "Requirements")
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        build-essential pkg-config python-is-python3 \
        libx11-dev libxkbfile-dev libsecret-1-dev libkrb5-dev \
        git git-lfs jq quilt rsync unzip \
    && rm -rf /var/lib/apt/lists/* \
    && git lfs install

# Shallow-clone code-server at the release tag and fetch its VS Code submodule.
ARG CODE_SERVER_VERSION="4.145.2"
RUN git clone --branch "v${CODE_SERVER_VERSION}" --depth 1 \
        https://github.com/coder/code-server /code-server \
    && git -C /code-server submodule update --init --depth 1
WORKDIR /code-server

# Apply code-server patches (see code-server/docs/CONTRIBUTING.md)
RUN quilt push -a
# `--foreground-scripts` streams node-gyp's native-build output
# which would be hidden by default.
# However, it also serializes the execution of `prepare` scripts across different packages.
# To recover some parallelism, `JOBS=max` parallelizes each package's native build.
RUN JOBS=max npm_config_foreground_scripts=true npm install

# Apply our patches on top of code-server's.
# We assume that these don't modify any `package.json`,
# so `npm install` above can be cached.
# Note that unlike code-server's own patches,
# these are rooted at code-server/ rather than at code-server/lib/vscode/
# so that we can patch both code-server and the vscode submodule.
COPY code-server-patches/ /code-server-patches
RUN for p in /code-server-patches/*.diff; do \
      [ -e "$p" ] || continue; echo "Applying $p"; patch -p1 < "$p" || exit 1; \
    done

# Build code-server (and not yet VS Code).
RUN npm run build
# Build VS Code with a remote extension host (REH),
# as well as a desktop target needed by @vscode/test-electron
# which we use to test our vscode-workbench extension
# (see code-server-patches/004-build-desktop.diff).
RUN VERSION="${CODE_SERVER_VERSION}" npm run build:vscode
RUN mv /code-server/lib/VSCode-linux-* /vscode-desktop
    # Lands in /code-server/release
RUN KEEP_MODULES=1 npm run release

# --- vscode-workbench tester: test our extension with patched VS Code ---
FROM base AS tester-vscode-workbench

# Dependencies for headless Electron and headless X server.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        xvfb \
        libgtk-3-0t64 libnss3 libasound2t64 \
    && rm -rf /var/lib/apt/lists/*

# Minimal set of files needed to build vscode-workbench.
COPY --parents vscode-workbench/ shared/ collab-server/ package.json package-lock.json tsconfig.json /workbench/
RUN cd /workbench && npm clean-install --ignore-scripts

COPY --from=builder-code-server /vscode-desktop /vscode-desktop
RUN cd /workbench/vscode-workbench \
    && APP_NAME="$(node -p "require('/vscode-desktop/resources/app/product.json').applicationName")" \
    && VSCODE_EXECUTABLE_PATH="/vscode-desktop/${APP_NAME}" \
       xvfb-run --auto-servernum npm run test

# --- base builder image: build and download prerequisites ---
FROM base AS builder-base

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        gcc g++ libc6-dev make unzip

COPY --from=builder-code-server /code-server/release /app/vscode-server

# Install builtin VS Code extensions. Workbench users get a read-only view of these.
# Cannot use `--install-builtin-extension` as it does not store in the builtin directory
# (behaves identically to `--install-extension`).
# FIXME: we install older even-better-toml at 0.19.1 since newer versions leak memory
# (https://github.com/tamasfe/taplo/issues/768#issuecomment-3431613488).
# Should be removed once leanprover.lean4 moves to using tombi-toml instead.
RUN install_vsix_as_builtin() { \
        wget -q -O /tmp/ext.vsix "https://open-vsx.org/api/$1/$2/$3/file/$1.$2-$3.vsix" \
        && unzip -q /tmp/ext.vsix "extension/*" -d /tmp \
        && mv /tmp/extension "/app/vscode-server/lib/vscode/extensions/$1.$2-universal" \
        && rm -rf /tmp/ext.vsix; \
    } \
    && install_vsix_as_builtin "leanprover" "lean4" "0.0.237" \
    && install_vsix_as_builtin "tamasfe" "even-better-toml" "0.19.1" \
    && install_vsix_as_builtin "mathematic" "vscode-pdf" "0.1.11"

# --- base runner image: runtime plus common tools ---
FROM base AS runner-base

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        nginx git bubblewrap gettext-base rsync \
        build-essential jq python3 \
        texlive-latex-base texlive-latex-recommended texlive-latex-extra \
        texlive-pictures texlive-fonts-recommended texlive-fonts-extra \
        texlive-luatex texlive-xetex texlive-plain-generic \
        ghostscript inkscape \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app/

EXPOSE 3000

ENTRYPOINT ["/app/workbench/start.sh"]

# --- dev runner image: /app/workbench and vscode-workbench are empty, expect host mounts ---
FROM runner-base AS runner-dev

# Tools for debugging and interactive development
RUN apt-get update \
    && apt-get install -y --no-install-recommends htop strace \
        mg nano vim-tiny \
        sqlite3 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder-base /app /app

ARG WORKBENCH_VERSION WORKBENCH_COMMIT
ENV WORKBENCH_VERSION=${WORKBENCH_VERSION} WORKBENCH_COMMIT=${WORKBENCH_COMMIT}

# --- prod builder image: bundle the extension and the Next.js server ---
FROM builder-base AS builder-prod

# Install production build of workbench extension
COPY ./vscode-workbench.vsix /tmp/ext.vsix
RUN unzip -q /tmp/ext.vsix "extension/*" -d /tmp \
    && mv /tmp/extension /app/vscode-server/lib/vscode/extensions/leanprover.workbench-universal \
    && rm -rf /tmp/ext.vsix

# Install and cache NPM dependencies
COPY --parents package.json package-lock.json */package.json /app/workbench/
RUN --mount=type=cache,target=/root/.npm cd /app/workbench && npm clean-install --ignore-scripts

# Build workbench frontend
COPY . /app/workbench
RUN cd /app/workbench \
    && npm rebuild && npx next typegen && npx prisma generate \
    && mkdir -p /tmp/build-dummy \
    && LEAN_WORKBENCH_DATA_DIR=/tmp/build-dummy \
       npx next build \
    && npm prune --omit=dev

# --- prod runner image: /app/ contains built server and workbench extension ---
FROM runner-base AS runner-prod

ENV NODE_ENV=production

COPY --from=builder-prod /app /app

ARG WORKBENCH_VERSION WORKBENCH_COMMIT
ENV WORKBENCH_VERSION=${WORKBENCH_VERSION} WORKBENCH_COMMIT=${WORKBENCH_COMMIT}
