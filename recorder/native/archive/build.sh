#!/bin/sh
set -eu
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
(cd "$tmp" && python3 "$OLDPWD/make-table.py")
# Zig 0.13.0, Node 8.16.2 N-API v4, baseline x86-64 ISA and glibc 2.17 ABI.
"${ZIG:-zig}" cc -target x86_64-linux-gnu.2.17 -O3 -fPIC -shared -g0 -s \
    -Wall -Wextra -Werror -Iinclude -I"$tmp" archive_native.c -o "$tmp/archive-linux-x64.node"
install -m 0755 "$tmp/archive-linux-x64.node" ../../files/archive-linux-x64.node
