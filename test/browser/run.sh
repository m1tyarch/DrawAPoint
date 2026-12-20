#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
node --input-type=module -e "import { run } from './test/browser/drive.mjs'; await run()"
