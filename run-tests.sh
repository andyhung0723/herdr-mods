#!/bin/sh
# Runs every mod's tests and the README checks, and exits non-zero if any of them fail.
cd "$(dirname "$0")" || exit 1

failed=0
node --experimental-vm-modules --test 'herdr-*/tests/*.test.mjs' 'tests/*.test.mjs' || failed=1
for test_file in tests/test_*.py herdr-*/tests/test_*.py; do
  echo "$test_file"
  python3 -B "$test_file" || failed=1
done
exit "$failed"
