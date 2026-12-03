#!/bin/bash
# Makes a separate working copy of the project for one package, so several packages can be built at
# the same time without touching each other's files:  scripts/agent-copy.sh event
# The copy lands in G:\microapp-agents\<name>, with the generated files, the built editor and
# camera.env, but without build caches. Build it with BUILDER=microservices-builder-<name>.
set -euo pipefail
name=${1:?package name}
src=/g/microapp
dst=/g/microapp-agents/$name
[ -e "$dst" ] && { echo "$dst exists already" >&2; exit 1; }
mkdir -p "$dst"
cd "$src"
tar -c --exclude=./target --exclude=./node_modules --exclude=./ui/node_modules --exclude=./.git --exclude='./build/*.eap' --exclude=./build/camera.lock --exclude=./build/dev.log . | tar -x -C "$dst"
echo "$dst"
