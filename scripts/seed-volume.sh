#!/bin/bash
# Seed the lean-workbench data volume with everything needed to run.
# Should be idempotent and safe to rerun.
#
# usage: seed-volume.sh [--install-toolchain]

set -euo pipefail

ROOT=${LEAN_WORKBENCH_DATA_DIR:?No data directory was specified}
INSTALL_TOOLCHAIN=0
SCRIPT_DIR=$(dirname "$0")

while [[ $# -gt 0 ]]; do
  case "$1" in
    --install-toolchain) INSTALL_TOOLCHAIN=1; shift 1 ;;
    *) echo "Unknown option: $1"; echo "Try --help"; exit 1 ;;
  esac
done

echo "[seed-volume] Data directory: $ROOT"
echo ""

STEP=0
TOTAL=3
if (( INSTALL_TOOLCHAIN )); then
  TOTAL=4
fi

# ------
STEP=$(( STEP + 1 ))
echo "[[ progress $STEP/$TOTAL Creating directory structure ]]"
mkdir -p "$ROOT"/{workspaces,db,package-sets,templates}

# ------
STEP=$(( STEP + 1 ))
echo "[[ progress $STEP/$TOTAL Installing elan ]]"
export ELAN_HOME="$ROOT/elan"
if [ ! -x "$ELAN_HOME/bin/elan" ]; then
  echo "[seed-volume] Downloading elan + Lean toolchain..."
  mkdir -p "$ELAN_HOME"
  curl -sSf https://raw.githubusercontent.com/leanprover/elan/master/elan-init.sh \
    | sh -s -- -y --no-modify-path --default-toolchain none
else
  echo "[seed-volume] elan already installed."
fi
# Side effecting: creates $ELAN_HOME/settings.toml
"$ELAN_HOME/bin/elan" show > /dev/null

# ------
if (( INSTALL_TOOLCHAIN )); then
  STEP=$(( STEP + 1 ))
  echo "[[ progress $STEP/$TOTAL Installing latest toolchain ]]"
  "$ELAN_HOME/bin/elan" install stable
  TOOLCHAIN_LIBDIR=$("$ELAN_HOME/bin/elan" run stable lean --print-libdir)
  "$ELAN_HOME/bin/elan" run stable lean --run "$SCRIPT_DIR/write-ilean-mmap.lean" "$TOOLCHAIN_LIBDIR" || printf "\033[1;31mWarning: failed to create .ilean.mmap files for toolchain\033[0m\n" >&2
fi

# -----
STEP=$(( STEP + 1 ))
echo "[[ progress $STEP/$TOTAL Creating a blank template ]]"
BLANK_TEMPLATE_DIR="$ROOT/templates/blank"
mkdir -p "$BLANK_TEMPLATE_DIR"
cat > "$BLANK_TEMPLATE_DIR/metadata.json" <<EOF
{ "name": "Blank", "description": "Empty workspace" }
EOF

echo "Finished seeding Workbench"
