#!/bin/bash
# Copies the sources into a build container, runs scripts/build.sh there and copies build/ back.
# No folder is shared with Docker. Usage: scripts/docker-build.sh [engine]
#
# BUILDER names the container (default: microservices-builder). Each name has its own container, source
# copy and build cache, so several copies of the project can build at the same time:
#   BUILDER=microservices-builder-event scripts/docker-build.sh
# A new builder starts from a copy of the default builder's cache, so its first build is quick.
set -euo pipefail
cd "$(dirname "$0")/.."
export MSYS_NO_PATHCONV=1
C=${BUILDER:-microservices-builder}
TARGET=microservices-target
[ "$C" = microservices-builder ] || TARGET="$C-target"
if [ -z "$(docker ps -q -f name=^$C\$)" ]; then
  docker rm -f $C >/dev/null 2>&1 || true
  if [ "$TARGET" != microservices-target ] && [ -z "$(docker volume ls -q -f name=^$TARGET\$)" ]; then
    echo "== new builder $C: copying the build cache"
    docker run --rm -v microservices-target:/from:ro -v $TARGET:/to microservices-build bash -c 'cp -a /from/. /to/'
  fi
  docker run -d --name $C -v $TARGET:/target -v microservices-registry:/opt/rust/cargo/registry microservices-build sleep infinity >/dev/null
fi
docker exec $C bash -c 'rm -rf /src && mkdir -p /src'
tar -c --exclude=./node_modules --exclude=./ui/node_modules --exclude=./target --exclude=./build --exclude=./.git --exclude=./camera.env . | docker exec -i $C tar -x -C /src
docker exec $C bash scripts/build.sh "$@"
mkdir -p build
docker cp $C:/src/build/. build/
