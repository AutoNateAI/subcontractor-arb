#!/bin/sh
set -eu
if [ "$(uname -s)" != Darwin ]; then
  echo "This installer requires macOS." >&2
  exit 1
fi

root=$(cd "$(dirname "$0")/.." && pwd -P)
node_bin=$(command -v node)
domain="gui/$(id -u)"
agents="$HOME/Library/LaunchAgents"
mkdir -p "$agents" "$root/var/log"

"$node_bin" --input-type=module - "$root" "$node_bin" "$agents" <<'NODE'
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [root, node, agents] = process.argv.slice(2);
const xml = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const string = value => `<string>${xml(value)}</string>`;
const jobs = [
  ['dashboard', [node, '--env-file-if-exists=.env', 'src/web/server.js'],
    '<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>15</integer>'],
  ['refresh', ['/bin/sh', 'scripts/refresh.sh', node],
    '<key>StartCalendarInterval</key><dict><key>Hour</key><integer>4</integer><key>Minute</key><integer>30</integer></dict>'],
];

for (const [kind, args, config] of jobs) {
  const label = `io.github.subcontractor-arb.${kind}`;
  const document = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "https://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${string(label)}
  <key>WorkingDirectory</key>${string(root)}
  <key>ProgramArguments</key><array>${args.map(string).join('')}</array>
  <key>StandardOutPath</key>${string(join(root, 'var/log', kind + '.log'))}
  <key>StandardErrorPath</key>${string(join(root, 'var/log', kind + '.error.log'))}
  ${config}
</dict>
</plist>
`;
  writeFileSync(join(agents, label + '.plist'), document);
}
NODE

for kind in dashboard refresh; do
  label="io.github.subcontractor-arb.$kind"
  plist="$agents/$label.plist"
  plutil -lint "$plist"
  if launchctl print "$domain/$label" >/dev/null 2>&1; then
    launchctl bootout "$domain/$label"
  fi
  launchctl bootstrap "$domain" "$plist"
done
echo "Dashboard launches at login. Data refresh runs daily at 4:30 a.m. local time."
