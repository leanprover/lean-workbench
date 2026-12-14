#!/usr/bin/env python3
"""One-time migration of project overlay metadata from `trusted.overlay.*` to `user.overlay.*` xattrs.

Projects built from package-set templates are overlayfs upper layers. overlayfs keeps metadata about them
in extended attributes, most importantly `overlay.opaque` on directories that a user deleted and
recreated, so that the package set's copy doesn't show through. Workbench used to mount these overlays
with `trusted.overlay.*` xattrs and now mounts them with `userxattr`, which reads `user.overlay.*`
instead. Without this migration, directories that were deleted and recreated in older versions show the
package set's files again, merged with the user's.

Run once, with the Workbench stopped, from the workbench root directory:

    docker compose run --rm --entrypoint python3 lean-workbench /app/workbench/scripts/migrate-overlay-xattrs.py

It must run as real root, as it does in the Workbench container without Docker's userns-remap: only the
host's root can read `trusted.*` xattrs. It copies xattrs and changes nothing else; rerunning it is
harmless. The original `trusted.overlay.*` xattrs are kept.
"""

import argparse
import collections
import os
import stat
import sys

# Copied: what overlayfs still uses with `userxattr`.
COPY = {'opaque', 'origin', 'impure', 'uuid'}
# Not copied: overlayfs refuses to follow these with `userxattr`. They are only written on kernels that
# enable the `redirect_dir` or `metacopy` overlay features by default.
UNSUPPORTED = {'redirect', 'metacopy'}
PREFIX = 'trusted.overlay.'


def is_real_root_with_sys_admin():
    with open('/proc/self/uid_map') as f:
        identity = f.read().split() == ['0', '0', '4294967295']
    with open('/proc/self/status') as f:
        cap_eff = next(int(line.split()[1], 16) for line in f if line.startswith('CapEff:'))
    CAP_SYS_ADMIN = 21
    return os.geteuid() == 0 and identity and bool(cap_eff & (1 << CAP_SYS_ADMIN))


def mounted_overlays(root):
    with open('/proc/self/mountinfo') as f:
        for line in f:
            fields = line.split()
            fstype = fields[fields.index('-') + 1]
            mountpoint = fields[4]
            if fstype == 'overlay' and (mountpoint + '/').startswith(root + '/'):
                yield mountpoint


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    ap.add_argument('data_dir', nargs='?', default=os.environ.get('LEAN_WORKBENCH_DATA_DIR', '/data'))
    ap.add_argument('-n', '--dry-run', action='store_true', help='only report what would be copied')
    args = ap.parse_args()

    root = os.path.realpath(args.data_dir)
    workspaces = os.path.join(root, 'workspaces')
    if not os.path.isdir(workspaces):
        sys.exit(f'{workspaces} does not exist; pass the data directory as an argument')
    if not is_real_root_with_sys_admin():
        sys.exit(
            'This must run as the host\'s root, with CAP_SYS_ADMIN, to read trusted.* xattrs: run it in the '
            'Workbench container (docker compose run, see the top of this file), and not under userns-remap.'
        )
    busy = list(mounted_overlays(root))
    if busy:
        sys.exit(f'Project overlays are mounted ({busy[0]}, ...): stop the Workbench first.')

    copied = collections.Counter()
    # `user.*` xattrs can only be set on regular files and directories. On other entries (symlinks, FIFOs, devices)
    # overlayfs only keeps `origin`, which only affects reported inode numbers.
    skipped = 0
    unsupported = []
    for dirpath, dirnames, filenames in os.walk(workspaces):
        if dirpath == workspaces:
            continue
        # workspaces/<user>/overlay-{work,merged}: overlayfs scratch space and mount points, not projects
        if os.path.dirname(dirpath) == workspaces:
            dirnames[:] = [d for d in dirnames if d not in ('overlay-work', 'overlay-merged')]
        for path in [dirpath] + [os.path.join(dirpath, name) for name in filenames + dirnames]:
            if path != dirpath and not os.path.islink(path) and os.path.isdir(path):
                continue  # visited as its own dirpath
            try:
                names = os.listxattr(path, follow_symlinks=False)
            except OSError:
                continue
            for name in names:
                if not name.startswith(PREFIX):
                    continue
                key = name[len(PREFIX) :]
                if key in UNSUPPORTED:
                    unsupported.append((key, path))
                elif key in COPY:
                    mode = os.lstat(path).st_mode
                    if not (stat.S_ISREG(mode) or stat.S_ISDIR(mode)):
                        skipped += 1
                        continue
                    if not args.dry_run:
                        value = os.getxattr(path, name, follow_symlinks=False)
                        os.setxattr(path, 'user.overlay.' + key, value, follow_symlinks=False)
                    copied[key] += 1

    verb = 'would copy' if args.dry_run else 'copied'
    total = sum(copied.values())
    print(f'{verb} {total} overlay xattrs under {workspaces}' + (f': {dict(copied)}' if total else ''))
    if skipped:
        print(f'skipped {skipped} xattrs on symlinks or special files (they only affect reported inode numbers)')
    if unsupported:
        print(
            f'\n{len(unsupported)} entries use overlayfs features that the new mount option cannot read, and may '
            'appear empty or unreadable in the editor. Please report this. Entries:',
            file=sys.stderr,
        )
        for key, path in unsupported:
            print(f'  {key}: {path}', file=sys.stderr)
        sys.exit(2)


if __name__ == '__main__':
    main()
