#!/bin/bash
# Runs the Next.js app and the Nginx reverse proxy.
# Docker container entrypoint (see ENTRYPOINT in Dockerfile).
# Path envvars default to their values in the Docker container.
set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

LEAN_WORKBENCH_DATA_DIR="${LEAN_WORKBENCH_DATA_DIR:-/data}"
VSCODE_SERVER_DIR="${VSCODE_SERVER_DIR:-/app/vscode-server}"
NGINX_CONF_DIR="${NGINX_CONF_DIR:-/etc/nginx}"
NGINX_LOG_DIR="${NGINX_LOG_DIR:-/var/log/nginx}"

APP_BASE_URL="$(jq --raw-output '.baseUrl // empty' "${LEAN_WORKBENCH_DATA_DIR}/config.json" 2>/dev/null || true)"
if [ -z "$APP_BASE_URL" ]; then
    if [ "${NODE_ENV:-}" != "production" ]; then
        APP_BASE_URL="http://workbench.localhost:3000"
    else
        printf "[start.sh] The production app requires baseUrl to be set in %s/config.json.\n" "$LEAN_WORKBENCH_DATA_DIR"
        exit 1
    fi
fi
APP_SCHEME="${APP_BASE_URL%%://*}" # http or https
APP_HOST="${APP_BASE_URL#*://}" # your-domain.com:3000/foobar
APP_HOST="${APP_HOST%%/*}" # your-domain.com:3000
APP_HOSTNAME="${APP_HOST%%:*}" # your-domain.com
APP_HOSTNAME_AS_NGINX_REGEX="${APP_HOSTNAME//./\\.}" # your-domain\.com
PUB_HOSTNAME="pub.${APP_HOSTNAME}"

# $PUB_HOSTNAME will cause an error in nginx if it's longer than 46 characters.
# If users encounter this, we can fix it by changing server_names_hash_bucket_size to a larger value, like 128
if (( ${#APP_HOSTNAME} > 42)); then
    printf "[start.sh] The application hostname, %s, cannot be longer than 42 characters.\n" "$APP_HOSTNAME"
    exit 1
fi
if [[ "$APP_HOSTNAME" =~ [A-Z] ]]; then
    printf "[start.sh] The application hostname, %s, must be lowercase.\n" "$APP_HOSTNAME"
    exit 1
fi

# Derived paths
NGINX_PID_PATH="${NGINX_LOG_DIR}/nginx.pid"
NGINX_ERROR_LOG_PATH="${NGINX_LOG_DIR}/error.log"
NGINX_ACCESS_LOG_PATH="${NGINX_LOG_DIR}/access.log"

# Ensure data subdirs exist
mkdir -p "${LEAN_WORKBENCH_DATA_DIR}/workspaces" "${LEAN_WORKBENCH_DATA_DIR}/db" "${LEAN_WORKBENCH_DATA_DIR}/package-sets" "${LEAN_WORKBENCH_DATA_DIR}/templates" "${LEAN_WORKBENCH_DATA_DIR}/publications"

# Without this, `lake` invocations will loudly complain
git config --global advice.detachedHead false

# SANDBOX_USERNS is a bind-mounted user namespace that all sandboxes will join.
# This user namespace's user id and group id mappings (`inside-sandbox:outside-sandbox:count`) must match the mapping expected in shared/node/bwrap.ts.
SANDBOX_USERNS=/run/workbench-userns
touch "$SANDBOX_USERNS"

if ! unshare --user="$SANDBOX_USERNS" --keep-caps --map-users=1000:61347:1 --map-groups=1000:61347:1 \
        sh -c 'echo 0 > /proc/sys/user/max_user_namespaces'
then
    printf "[start.sh] Could not create user namespace for sandboxes at %s.\n" "$SANDBOX_USERNS"
    exit 1
fi

# Create an API key for the next server to authenticate to the shard manager
(umask 077; openssl rand -base64 36 > "${LEAN_WORKBENCH_DATA_DIR}/shard-auth-secret")

# Start the Next.js app in the background
export LEAN_WORKBENCH_DATA_DIR VSCODE_SERVER_DIR NGINX_CONF_DIR NGINX_LOG_DIR
if [ "${NODE_ENV}" = "production" ]; then
    cd "${SCRIPT_DIR}" && node_modules/.bin/next start --port 3002 &
else
    # Dev mode: ${SCRIPT_DIR} is mounted read-only by the host.
    # Make build-time container writes succeed by directing them to a tmpfs.
    # NOTE: also tried a tmpfs overlay on all of ${SCRIPT_DIR};
    # but editing the lower layer of a mounted overlay is undefined behavior
    # (https://docs.kernel.org/filesystems/overlayfs.html#changes-to-underlying-filesystems),
    # and in practice inotify events for HMR don't propagate in that case.
    mkdir -p /tmp/workbench.tmpfs
    mountpoint -q /tmp/workbench.tmpfs || mount -t tmpfs tmpfs /tmp/workbench.tmpfs
    for d in node_modules .next; do
        mkdir -p "/tmp/workbench.tmpfs/$d.upper" "/tmp/workbench.tmpfs/$d.work"
        mount -t overlay overlay \
            -o "lowerdir=${SCRIPT_DIR}/$d,upperdir=/tmp/workbench.tmpfs/$d.upper,workdir=/tmp/workbench.tmpfs/$d.work" \
            "${SCRIPT_DIR}/$d"
    done
    for f in package.json package-lock.json next-env.d.ts; do
        cp "${SCRIPT_DIR}/$f" "/tmp/workbench.tmpfs/$f"
        mount --bind "/tmp/workbench.tmpfs/$f" "${SCRIPT_DIR}/$f"
    done

    # Rebuild native SQLite bindings before starting in case Docker and host are different platforms
    # Build node-pty because its binaries aren't shipped for Linux systems
    cd "${SCRIPT_DIR}" && npm rebuild better-sqlite3 node-pty && node_modules/.bin/next dev --port 3002 &
fi
APP_PID=$!
trap 'kill $APP_PID 2>/dev/null' EXIT

# Start shard manager in the background
if [ "${NODE_ENV}" = "production" ]; then
    APP_BASE_URL="$APP_BASE_URL" node "${SCRIPT_DIR}/shard-manager/src/server.ts" &
else
    APP_BASE_URL="$APP_BASE_URL" node --watch --watch-preserve-output "${SCRIPT_DIR}/shard-manager/src/server.ts" &
fi
SHARD_MANAGER_PID=$!
# Replaces previous trap
trap 'kill $APP_PID $SHARD_MANAGER_PID 2>/dev/null' EXIT

# Prepare Nginx config from template
mkdir -p "${NGINX_CONF_DIR}"
export NGINX_PID_PATH NGINX_ERROR_LOG_PATH NGINX_ACCESS_LOG_PATH NGINX_CONF_DIR APP_BASE_URL APP_HOSTNAME PUB_HOSTNAME APP_SCHEME APP_HOSTNAME_AS_NGINX_REGEX
# shellcheck disable=SC2016 # envsubst requires unexpanded variable names
envsubst '$NGINX_PID_PATH $NGINX_ERROR_LOG_PATH $NGINX_ACCESS_LOG_PATH $NGINX_CONF_DIR $APP_BASE_URL $APP_HOSTNAME' \
    < "${SCRIPT_DIR}/nginx.conf.template" \
    > "${NGINX_CONF_DIR}/nginx.conf"

# shellcheck disable=SC2016 # envsubst requires unexpanded variable names
envsubst '$APP_SCHEME $APP_HOSTNAME_AS_NGINX_REGEX' \
    > "${NGINX_CONF_DIR}/vsc.conf" \
    < "${SCRIPT_DIR}/nginx-vsc.conf.template"

# shellcheck disable=SC2016 # envsubst requires unexpanded variable names
envsubst '$APP_HOSTNAME_AS_NGINX_REGEX' \
    > "${NGINX_CONF_DIR}/file.conf" \
    < "${SCRIPT_DIR}/nginx-file.conf.template"

# shellcheck disable=SC2016 # envsubst requires unexpanded variable names
envsubst '$PUB_HOSTNAME' < "${SCRIPT_DIR}/nginx-pub.conf.template" > "${NGINX_CONF_DIR}/pub.conf"
# shellcheck disable=SC2016 # envsubst requires unexpanded variable names
envsubst '$APP_HOSTNAME $APP_HOSTNAME_AS_NGINX_REGEX $APP_BASE_URL' < "${SCRIPT_DIR}/nginx-app.conf.template" > "${NGINX_CONF_DIR}/app.conf"

# Start Nginx in the background
nginx -e "${NGINX_ERROR_LOG_PATH}" -c "${NGINX_CONF_DIR}/nginx.conf" &
NGINX_PID=$!
# Replaces previous trap
trap 'kill $APP_PID $SHARD_MANAGER_PID $NGINX_PID 2>/dev/null' EXIT

echo "[start.sh] Public URL: ${APP_BASE_URL}"
echo "[start.sh] Nginx listening for forwarded requests on port 3000"

wait -n $APP_PID $SHARD_MANAGER_PID $NGINX_PID || true

# Show oom-killer events from the last 10 seconds, in case that is what caused us to exit
dmesg --ctime --since '10 sec ago' 2>/dev/null | grep --ignore-case 'killed process' | tail -5
