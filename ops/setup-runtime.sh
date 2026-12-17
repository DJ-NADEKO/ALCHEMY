#!/bin/sh
set -eu
cd /opt/alchemy
test "$(id -u)" = 0
test "$(/usr/bin/node -p 'process.versions.node.split(".")[0]')" = 24
test "$(timedatectl show -p NTPSynchronized --value)" = yes
test -x /usr/bin/flock
systemctl --version >/dev/null
/usr/bin/node -e 'for(const p of ["decimal.js","zod","@supabase/supabase-js","node:sqlite"])require(p)'
getent group alchemy >/dev/null || groupadd --system alchemy
id alchemy >/dev/null 2>&1 || useradd --system -g alchemy --home-dir /var/lib/alchemy --shell /usr/sbin/nologin alchemy
test "$(id -gn alchemy)" = alchemy
for dir in /var/lib/alchemy /var/lib/alchemy/backups /etc/alchemy/keys; do
  if [ ! -d "$dir" ]; then install -d -o alchemy -g alchemy -m 0700 "$dir"; fi
  test "$(stat -c %U:%a "$dir")" = alchemy:700
done
if [ ! -e /etc/alchemy/runtime.env ]; then install -m 0600 ops/runtime.env.example /etc/alchemy/runtime.env; fi
unit=/etc/systemd/system/alchemy-runtime.service
if [ -e "$unit" ]; then cmp ops/alchemy-runtime.service "$unit"; else install -m 0644 ops/alchemy-runtime.service "$unit"; fi
systemctl daemon-reload
