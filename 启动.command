#!/bin/zsh
set -eu
cd -- "$(dirname -- "$0")"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null || ! node -e 'const [major,minor]=process.versions.node.split(".").map(Number); process.exit(major > 22 || major === 22 && minor >= 23 ? 0 : 1)' ; then
  echo '需要 Node.js 22.23 或更高版本。'
  exit 1
fi
if [[ ! -f node_modules/parse5/package.json || ! -f node_modules/re2-wasm/package.json ]]; then
  npm ci --offline --ignore-scripts --no-audit --no-fund --cache "${TMPDIR:-/tmp}/zotero-desk-npm"
fi
if [[ "${1:-}" == "--demo" ]]; then
  exec node --disable-warning=ExperimentalWarning server/app.ts --demo
fi
exec node --disable-warning=ExperimentalWarning server/app.ts
