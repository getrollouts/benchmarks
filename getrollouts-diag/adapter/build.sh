#!/usr/bin/env bash
# Builds the @computesdk/getrollouts adapter inside a checkout of the ComputeSDK monorepo
# (pinned commit) and bundles it with its two framework packages into one ESM file,
# getrollouts-diag/adapter-bundle/getrollouts-adapter.mjs, which providers.ts imports.
# Usage: build.sh [--test]   (--test also runs the package's test suite, live if GETROLLOUTS_API_KEY is set)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/../adapter-bundle"
WORK="${WORK:-/tmp/computesdk-getrollouts}"
COMMIT="${COMPUTESDK_COMMIT:-9216337}"

rm -rf "$WORK"
git clone -q https://github.com/computesdk/computesdk.git "$WORK"
git -C "$WORK" checkout -q "$COMMIT"
PKG="$WORK/packages/getrollouts"
mkdir -p "$PKG"
cp -r "$HERE/src" "$HERE/package.json" "$PKG/"
# Same build/test configuration as the other provider packages.
cp "$WORK/packages/isorun/tsconfig.json" "$WORK/packages/isorun/tsup.config.ts" "$WORK/packages/isorun/vitest.config.ts" "$PKG/"

cd "$WORK"
pnpm install --no-frozen-lockfile --filter "@computesdk/getrollouts..." --filter "@computesdk/test-utils..." >/dev/null
for p in cmd daemond computesdk provider test-utils getrollouts; do
  (cd "packages/$p" && pnpm run build >/dev/null)
done
(cd "$PKG" && pnpm run typecheck && pnpm run lint)
if [ "${1:-}" = "--test" ]; then (cd "$PKG" && pnpm run test); fi

# One file for the benchmark runner: the adapter plus @computesdk/provider and computesdk.
cat > "$PKG/tsup.bundle.config.ts" <<EOF
import { defineConfig } from 'tsup'
export default defineConfig({
  entry: { 'getrollouts-adapter': 'src/index.ts' },
  format: ['esm'], platform: 'node', target: 'node20', dts: false, splitting: false, clean: true,
  outDir: '$OUT',
  noExternal: ['@computesdk/provider', 'computesdk', '@computesdk/cmd', 'daemond'],
  external: ['readline/promises'],
  banner: { js: "import { createRequire as __grCreateRequire } from 'node:module'; const require = __grCreateRequire(import.meta.url);" },
})
EOF
(cd "$PKG" && npx tsup --config tsup.bundle.config.ts >/dev/null)
echo "adapter bundle: $OUT/getrollouts-adapter.mjs ($(wc -c < "$OUT/getrollouts-adapter.mjs") bytes)"
