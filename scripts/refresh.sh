#!/bin/sh
# Run both sources even if one is temporarily unavailable.
set -u
cd "$(dirname "$0")/.." || exit 1
node_bin=${1:-node}
result=0
"$node_bin" --dns-result-order=ipv4first --env-file-if-exists=.env src/cli.js sync || result=1
"$node_bin" --env-file-if-exists=.env src/cli.js sam || result=1
exit "$result"
