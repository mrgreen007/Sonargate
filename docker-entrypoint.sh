#!/bin/sh
set -e

# Ensure volume mount-points exist and are writable by "node" (UID 1000).
# Docker volume mounts replace build-time directories, so ownership
# must be fixed at runtime before dropping privileges.
for dir in /app/data /app/staging /app/library; do
  mkdir -p "$dir"
  chown node:node "$dir"
done

# Drop root privileges and exec the CMD as the "node" user
exec gosu node "$@"
