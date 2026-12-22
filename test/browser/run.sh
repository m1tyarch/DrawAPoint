#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
if [ "${1:-}" = rooms ]; then
  exec node --input-type=module -e "import { rooms } from './test/browser/rooms.mjs'; await rooms()"
fi
node --input-type=module -e "import { run } from './test/browser/drive.mjs'; await run()"
