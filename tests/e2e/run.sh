#!/usr/bin/env bash
# Runs every e2e suite against a throwaway mongod + a production build of the app. See README.md.
#   tests/e2e/run.sh                 all suites
#   tests/e2e/run.sh today search    only these
# Environment (all optional):
#   SKIP_BUILD=1       reuse the existing .next build
#   E2E_MPORT, E2E_APORT, E2E_DPORT   ports (default 27281, 3281, 4401); each builder uses its own
#   MONGOD=<path>      mongod binary (default: C:\Program Files\MongoDB\Server\8.2\bin\mongod.exe)
#   PLAYWRIGHT_CORE=<folder of playwright-core>   CHROME_EXE=<chrome.exe>
#   E2E_LOGS=<dir>     keep each suite's log there (default: temp dir, deleted at the end); the app server log too
#   E2E_WAIT=<s>       idle time of the nav-preload suites (default 65)
#   E2E_EXTRA='name|file|seed|plain'   one extra throwaway suite (a probe), run after the others
#   ui-tour is a capture suite for design review: it runs only when named (ONLY_WHEN_NAMED below), never in the default full run.
# Never touches the real database: it starts its own mongod on 27281 and the app on 3281, and cleans both up.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
MONGOD="${MONGOD:-/c/Program Files/MongoDB/Server/8.2/bin/mongod.exe}"
MPORT=${E2E_MPORT:-27281}
APORT=${E2E_APORT:-3281}
DPORT=${E2E_DPORT:-4401}

# Suites that run only when named on the command line (they take minutes and write screenshots for people).
ONLY_WHEN_NAMED=" ui-tour "

# name | file | seed profile | server mode
SUITES="
today|today.mjs|today|plain
claude-page|claude-page.mjs|none|plain
mcp-get|mcp-get.mjs|none|plain
mcp-relist|mcp-relist.mjs|none|plain
nav|nav.mjs|nav|plain
nav-cross|nav-cross.mjs|nav|plain
pull-refresh|pull-refresh.mjs|nav|plain
nav-preload-1|nav-preload-1.mjs|nav|plain
nav-preload-2|nav-preload-2.mjs|nav|plain
fix-check|fix-check.mjs|none|plain
settings|settings.mjs|none|plain
get-started|get-started.mjs|none|plain
review|review.mjs|base|plain
search|search.mjs|base|plain
search-all|search-all.mjs|none|plain
dispatcher-backend|dispatcher-backend.mjs|none|plain
dispatcher-backend-2|dispatcher-backend-2.mjs|base|plain
dispatcher-ui|dispatcher-ui.mjs|none|plain
dispatcher-trust|dispatcher-trust.mjs|none|discord
dispatch-key|dispatch-key.mjs|none|plain
launcher-backend|launcher-backend.mjs|none|plain
turbo|turbo.mjs|none|plain
vscode-reopen|vscode-reopen.mjs|none|plain
connect|connect.mjs|none|plain
recurring|recurring.mjs|none|plain
subtasks|subtasks.mjs|none|plain
flow-s1|flow-s1.mjs|none|plain
flow-s2|flow-s2.mjs|none|plain
flow-h1|flow-h1.mjs|none|plain
flow-h4|flow-h4.mjs|none|plain
flow-h5|flow-h5.mjs|none|plain
flow-pickup|flow-pickup.mjs|none|plain
flow-rate-limit|flow-rate-limit.mjs|none|plain
flow-need-handoff|flow-need-handoff.mjs|none|plain
flow-lanes|flow-lanes.mjs|none|plain
flow-nudges|flow-nudges.mjs|none|plain
flow-h6|flow-h6.mjs|none|plain
flow-h7|flow-h7.mjs|none|plain
flow-h9|flow-h9.mjs|none|plain
flow-h8|flow-h8.mjs|none|plain
flow-live|flow-live.mjs|none|plain
flow-h10|flow-h10.mjs|none|plain
flow-h13|flow-h13.mjs|none|plain
flow-h13-ui|flow-h13-ui.mjs|none|plain
flow-h11|flow-h11.mjs|none|plain
flow-h12|flow-h12.mjs|none|plain
flow-h14|flow-h14.mjs|none|plain
flow-h15|flow-h15.mjs|none|plain
flow-state-edit|flow-state-edit.mjs|none|plain
flow-parked|flow-parked.mjs|none|plain
flow-state-lists|flow-state-lists.mjs|none|plain
flow-ui-p1|flow-ui-p1.mjs|none|plain
flow-ui-p2|flow-ui-p2.mjs|today|plain
flow-ui-p3|flow-ui-p3.mjs|none|plain
flow-ui-p4|flow-ui-p4.mjs|none|plain
flow-ui-p5|flow-ui-p5.mjs|none|plain
flow-ms1|flow-ms1.mjs|none|plain
flow-ms2|flow-ms2.mjs|none|plain
flow-ms3|flow-ms3.mjs|none|plain
flow-ms4|flow-ms4.mjs|none|plain
flow-ms5|flow-ms5.mjs|none|plain
flow-ms6|flow-ms6.mjs|none|plain
messages-word|messages-word.mjs|none|plain
detection|detection.mjs|none|plain
holdings-replay|holdings-replay.mjs|none|plain
holdings-fixes|holdings-fixes.mjs|none|plain
surfaces-replay|surfaces-replay.mjs|none|plain
event-timing|event-timing.mjs|none|plain
state-replay|state-replay.mjs|none|plain
brief-replay|brief-replay.mjs|none|plain
dispatch-clear-replay|dispatch-clear-replay.mjs|none|plain
usage-clear-replay|usage-clear-replay.mjs|none|plain
worker-process|worker-process.mjs|none|plain
hook-identity|hook-identity.mjs|none|plain
unfiled-roster|unfiled-roster.mjs|none|plain
messages-to-sessions|messages-to-sessions.mjs|none|plain
flow-w1|flow-w1.mjs|none|plain
sessions-state|sessions-state.mjs|none|plain
flow-w3|flow-w3.mjs|none|plain
usage|usage.mjs|none|plain
auth|auth.mjs|none|plain
tenancy|tenancy.mjs|none|plain
team|team.mjs|none|plain
oauth|oauth.mjs|none|plain
oauth-limits|oauth-limits.mjs|none|plain
sharing|sharing.mjs|none|plain
calendar|calendar.mjs|none|plain
reel|reel.mjs|none|reel
push|push.mjs|none|plain
live|live.mjs|none|plain
budgets|budgets.mjs|none|plain
headers|headers.mjs|none|plain
alerts-once|alerts-once.mjs|none|discord
flow-b4|flow-b4.mjs|none|plain
flow-hooks|flow-hooks.mjs|none|plain
replay-no-sid|replay-no-sid.mjs|none|plain
replay-read-printed|replay-read-printed.mjs|none|plain
replay-placed-no-folder|replay-placed-no-folder.mjs|none|plain
agent-start|agent-start.mjs|none|plain
device-alias|device-alias.mjs|none|plain
backfill|backfill.mjs|none|plain
key-hook-facts|key-hook-facts.mjs|none|plain
agent-renew|agent-renew.mjs|none|plain
session-merge|session-merge.mjs|none|plain
session-identity-replay|session-identity-replay.mjs|none|plain
clear-oauth-replay|clear-oauth-replay.mjs|none|plain
flow-h2|flow-h2.mjs|none|plain
claude-usage|claude-usage.mjs|none|plain
agent-state|agent-state.mjs|none|plain
discord-link|discord-link.mjs|none|discord
discord-v4|discord-v4.mjs|none|discord
leak-audit|leak-audit.mjs|none|discord
activity-all|activity-all.mjs|none|plain
flow-n1|flow-n1.mjs|none|plain
flow-n2|flow-n2.mjs|none|plain
flow-n3|flow-n3.mjs|none|plain
flow-n4|flow-n4.mjs|none|plain
flow-notes-search|flow-notes-search.mjs|none|plain
flow-r1|flow-r1.mjs|none|plain
flow-r8a|flow-r8a.mjs|none|plain
delpat-os|delpat-os.mjs|none|delpat
mail|mail.mjs|none|mail
mail-paste|mail-paste.mjs|none|mailpaste
intake|intake.mjs|none|intake
intake-off|intake-off.mjs|none|plain
whats-new|whats-new.mjs|none|whatsnew
whats-new-late|whats-new-late.mjs|none|whatsnewlate
delpat-os-off|delpat-os-off.mjs|none|plain
ui-tour|ui-tour.mjs|none|whatsnew
${E2E_EXTRA:-}
"

TMP="$(mktemp -d "${TMPDIR:-${TEMP:-/tmp}}/wos-e2e.XXXXXX")"
DBPATH="$TMP/db"
LOGS="${E2E_LOGS:-$TMP/logs}"
mkdir -p "$DBPATH" "$LOGS"
ENVFILE="$ROOT/.env.local"
ENVBAK="$ROOT/.env.local.e2e-bak"
MOVED=0
STARTED_MONGO=0
STARTED_APP=0
SERVER_PID=""

port_busy() { netstat -ano | tr -d '\r' | grep -qE ":$1[[:space:]].*LISTENING"; }
kill_port() {
  local pid
  for pid in $(netstat -ano | tr -d '\r' | grep -E ":$1[[:space:]].*LISTENING" | awk '{print $NF}' | sort -u); do
    taskkill //PID "$pid" //F //T >/dev/null 2>&1
  done
}
stop_server() {
  if [ "$STARTED_APP" = 1 ]; then
    # $! is a Git Bash pid: taskkill needs the Windows one (a raw $! can name an unrelated process and its tree).
    # Kill it by that pid while it still runs (so the pid cannot have been reused), then whatever holds the port.
    local wp
    wp=$(cat "/proc/$SERVER_PID/winpid" 2>/dev/null)
    [ -n "$wp" ] && taskkill //PID "$wp" //F //T >/dev/null 2>&1
    kill_port "$APORT"
    SERVER_PID=""
    STARTED_APP=0
  fi
}
cleanup() {
  trap - EXIT INT TERM HUP
  stop_server
  if [ "$STARTED_MONGO" = 1 ]; then kill_port "$MPORT"; sleep 1; fi
  if [ "$MOVED" = 1 ] && [ -e "$ENVBAK" ]; then mv "$ENVBAK" "$ENVFILE"; fi
  if [ -n "${E2E_LOGS:-}" ] && [ -e "$TMP/server.log" ]; then cp "$TMP/server.log" "$LOGS/server.log"; fi
  rm -rf "$TMP/db" "$TMP/hidden-tool" "$TMP/shots" "$TMP/mongod.log" "$TMP/server.log" "$TMP/build.log" "$TMP/mail" "$TMP/state.json" "$TMP/team.json"
  if [ -z "${E2E_LOGS:-}" ]; then rm -rf "$LOGS"; fi
  rmdir "$TMP" 2>/dev/null
}
trap cleanup EXIT INT TERM HUP

# ---- refuse to run over anything that is not ours ----
for pt in $MPORT $APORT $DPORT; do
  if port_busy $pt; then echo "port $pt is already in use by something else; not touching it. Aborting."; exit 2; fi
done
if [ ! -x "$MONGOD" ] && [ ! -f "$MONGOD" ]; then echo "mongod not found at $MONGOD (set MONGOD=...)"; exit 2; fi

# ---- .env.local aside (it holds the real database URI) ----
if [ -e "$ENVBAK" ]; then
  if [ -e "$ENVFILE" ]; then echo "$ENVBAK and $ENVFILE both exist; resolve by hand. Aborting."; exit 2; fi
  mv "$ENVBAK" "$ENVFILE"   # leftover from an interrupted run
fi
if [ -e "$ENVFILE" ]; then mv "$ENVFILE" "$ENVBAK" && MOVED=1; fi

# ---- one shared environment for the app and every suite ----
export MONGODB_URI="mongodb://127.0.0.1:$MPORT/?replicaSet=rs0&directConnection=true"
export MONGODB_DB=workos_e2e
export BETTER_AUTH_SECRET=test-secret-e2e-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
export APP_PASSWORD= SESSION_SECRET= MCP_TOKEN= MCP_ALLOW_URL_TOKEN= TRUST_PROXY=
# Better Auth's sign-in rate limit counts every suite's sign-ins from 127.0.0.1; the auth suite checks limits itself.
export OAUTH_PRUNE_EVERY_MS=0 # the oauth suite checks the unused-client prune at once
export AUTH_RATE_LIMIT="${E2E_AUTH_RATE_LIMIT:-off}"
# Mail is written as JSON files here instead of being sent (lib/mail.ts); the auth suite reads reset links from it.
export MAIL_CAPTURE_DIR="$TMP/mail" E2E_STATE="$TMP/state.json"
export E2E_NO_NET=1 # the server makes no outbound calls (lib/data/repo-visibility.ts asks GitHub whether a repo is public)
export CRON_SECRET=testcron-e2e-0123456789abcdef
export CRON_ALLOW_AT=1 # the e2e build is a production build; this lets the cron take ?at= (app/api/cron/alerts/route.ts)
# Server actions use a key from the environment, as on the server (docs/ops/hosting.md "The build's secrets"); fresh per run.
export NEXT_SERVER_ACTIONS_ENCRYPTION_KEY="$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")"
# The e2e owner runs the deployment (lib/operator.ts): health, Discord registration and servers, Usage.
export OPERATOR_EMAILS=e2e-owner@example.test
export APP_TZ=Asia/Kolkata
# A file the mcp-relist suite writes a tool name into to hide that tool from tools/list (lib/mcp/server.ts syncTestHiddenTool).
export E2E_HIDDEN_TOOL_FILE="$TMP/hidden-tool"
# No default quiet hours (lib/profile.ts): the profile cache is shared across suites, so a suite run at night would
# otherwise see 23:00–08:00 from an earlier suite and hold its alerts. Suites that test quiet hours set them per person.
export DEFAULT_QUIET_HOURS=none
export APP_URL="http://localhost:$APORT" E2E_BASE="http://localhost:$APORT"
export E2E_MONGO_PORT=$MPORT E2E_DISCORD_PORT=$DPORT
export E2E_SHOTS="${E2E_SHOTS:-$TMP/shots}"
export DISCORD_BOT_TOKEN= DISCORD_PUBLIC_KEY= DISCORD_APPLICATION_ID= DISCORD_API_BASE= DISCORD_CLIENT_SECRET=
export DELPAT_OS_CLIENT_ID= DELPAT_OS_CLIENT_SECRET= DELPAT_OS_ISSUER= DELPAT_OS_TOKEN_KEY=
export MAILLOOM_AGENT_URL= MAILLOOM_WEB_URL= MAIL_KEY_SECRET= MAILLOOM_CLIENT_ID= MAILLOOM_CLIENT_SECRET=
export MAILLOOM_INTAKE_TOKEN= MAILLOOM_INTAKE_PROJECT= MAILLOOM_NOTICE_CHANNEL=
# The app server's log: the mail suite checks no Mailloom key or code ever reaches it, the intake suite no token or report text.
export E2E_SERVER_LOG="$TMP/server.log"
export VAPID_PUBLIC_KEY= VAPID_PRIVATE_KEY= VAPID_SUBJECT=
export EMAIL_HOST= EMAIL_PORT= EMAIL_SECURE= EMAIL_USER= EMAIL_PASSWORD= EMAIL_FROM= EMAIL_FROM_NAME= OWNER_EMAIL=
mkdir -p "$MAIL_CAPTURE_DIR"
# A throwaway Ed25519 key pair: the discord suites sign interactions with it, the app checks them with the public half.
read -r E2E_DISCORD_PUB E2E_DISCORD_PRIV < <(node -e "const k=require('crypto').generateKeyPairSync('ed25519');console.log(k.publicKey.export({format:'der',type:'spki'}).subarray(12).toString('hex'),k.privateKey.export({format:'der',type:'pkcs8'}).toString('base64'))")
export E2E_DISCORD_PRIV

# ---- throwaway mongod, single-node replica set ----
echo "starting mongod on $MPORT (dbpath $DBPATH)"
nohup "$MONGOD" --replSet rs0 --port $MPORT --bind_ip 127.0.0.1 --dbpath "$(cygpath -w "$DBPATH" 2>/dev/null || echo "$DBPATH")" --logpath "$(cygpath -w "$TMP/mongod.log" 2>/dev/null || echo "$TMP/mongod.log")" >/dev/null 2>&1 &
STARTED_MONGO=1
ok=0
for i in $(seq 1 30); do
  if (cd "$HERE" && node rsinit.mjs >/dev/null 2>&1); then ok=1; break; fi
  sleep 1
done
[ "$ok" = 1 ] || { echo "mongod did not come up"; exit 2; }

# ---- build once ----
if [ "${SKIP_BUILD:-0}" = 1 ] && [ -f "$ROOT/.next/BUILD_ID" ]; then
  echo "SKIP_BUILD: reusing .next"
else
  echo "building (npm run build)"
  (cd "$ROOT" && npm run build) >"$TMP/build.log" 2>&1 || { echo "BUILD FAILED"; tail -40 "$TMP/build.log"; exit 3; }
fi

start_server() {
  # The delpat mode points Work OS at a stub Delpat OS that the delpat-os suite runs on the discord stub's port.
  if [ "$1" = delpat ]; then
    export DELPAT_OS_CLIENT_ID=cli_e2e_client DELPAT_OS_CLIENT_SECRET=e2e-delpat-client-secret-0123456789 DELPAT_OS_ISSUER="http://127.0.0.1:$DPORT" E2E_NO_SINGLE_FLIGHT=1
  else
    export DELPAT_OS_CLIENT_ID= DELPAT_OS_CLIENT_SECRET= DELPAT_OS_ISSUER= E2E_NO_SINGLE_FLIGHT=
  fi
  if [ "$1" = discord ] || [ "$1" = intake ]; then
    export DISCORD_BOT_TOKEN=test-bot-token DISCORD_APPLICATION_ID=222222222222222222
    export DISCORD_PUBLIC_KEY="$E2E_DISCORD_PUB" DISCORD_API_BASE="http://127.0.0.1:$DPORT" DISCORD_CLIENT_SECRET=e2e-client-secret
  else
    export DISCORD_BOT_TOKEN= DISCORD_APPLICATION_ID= DISCORD_PUBLIC_KEY= DISCORD_API_BASE= DISCORD_CLIENT_SECRET=
  fi
  # mail: a fake Mailloom on the discord stub's port, with Connect (its client id and secret); mailpaste: no Connect client.
  if [ "$1" = mail ]; then
    export MAILLOOM_AGENT_URL="http://127.0.0.1:$DPORT/api/agent/v1" MAILLOOM_WEB_URL="http://127.0.0.1:$DPORT/mail"
    export MAILLOOM_CLIENT_ID=work-os-e2e MAILLOOM_CLIENT_SECRET=e2e-mailloom-client-secret-0123456789abcdef
  elif [ "$1" = mailpaste ]; then
    export MAILLOOM_AGENT_URL="http://127.0.0.1:$DPORT/api/agent/v1" MAILLOOM_WEB_URL=https://mail.delpat.test MAILLOOM_CLIENT_ID= MAILLOOM_CLIENT_SECRET=
  else
    export MAILLOOM_AGENT_URL= MAILLOOM_WEB_URL= MAILLOOM_CLIENT_ID= MAILLOOM_CLIENT_SECRET=
  fi
  # intake: the Mailloom report intake on, for one project the intake suite creates (its id is fixed here), and its
  # Discord notices to one channel through the bot, against the suite's stub Discord API.
  if [ "$1" = intake ]; then
    export MAILLOOM_INTAKE_TOKEN=e2e-intake-token-0123456789abcdefghijklmnopqrstuv MAILLOOM_INTAKE_PROJECT=e2e-intake-project MAILLOOM_NOTICE_CHANNEL=333333333333333333
  else
    export MAILLOOM_INTAKE_TOKEN= MAILLOOM_INTAKE_PROJECT= MAILLOOM_NOTICE_CHANNEL=
  fi
  # What's new (lib/whats-new-seen.ts): every other suite runs on a day long after every entry, so nothing in
  # lib/whats-new.ts shows and adding an entry never changes them; the whats-new suites pin days around the entries dated up to WN_BASE.
  # The days are fixed, not the newest entry's date: entries span more than NEW_DAYS now, and tests/e2e/whats-new.mjs reads which entries
  # are live on the pinned day from lib/whats-new.ts, so an entry dated after WN_BASE never changes them.
  WN_BASE=2026-11-22
  wn_day() { node -e "const x=new Date(process.argv[1]+'T00:00:00Z');x.setUTCDate(x.getUTCDate()+Number(process.argv[2]));console.log(x.toISOString().slice(0,10))" "$WN_BASE" "$1"; }
  case "$1" in
    # WN_BASE: every entry dated up to it is live and still new.
    whatsnew) export E2E_WHATS_NEW_TODAY="$(wn_day 0)" ;;
    # 14 days after WN_BASE, so nothing is new any more.
    whatsnewlate) export E2E_WHATS_NEW_TODAY="$(wn_day 14)" ;;
    *) export E2E_WHATS_NEW_TODAY=2099-01-01 ;;
  esac
  if [ "$1" = reel ]; then
    export IG_GRAPH_BASE="http://127.0.0.1:$DPORT" IG_ACCOUNT_ID=17841400000000001 IG_PAGE_TOKEN=e2e-ig-token-SECRETVALUE-0123456789 IG_DELAY_SCALE=0.01 IG_E2E=1
  else
    export IG_GRAPH_BASE= IG_ACCOUNT_ID= IG_PAGE_TOKEN= IG_DELAY_SCALE= IG_E2E=
  fi
  (cd "$ROOT" && exec npx next start -p $APORT) >"$TMP/server.log" 2>&1 &
  SERVER_PID=$!
  STARTED_APP=1
  local i code
  for i in $(seq 1 60); do
    code=$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$APORT/login" || true)
    [ "$code" = 200 ] && return 0
    sleep 1
  done
  echo "server did not come up"; tail -20 "$TMP/server.log"; return 1
}
echo "starting app on $APORT"
MODE=plain
start_server plain || exit 3

# ---- run ----
WANT=" $* "
ROWS=""
FAILED_SUITES=0
while IFS='|' read -r name file profile mode; do
  [ -z "$name" ] && continue
  if [ $# -gt 0 ] && [[ "$WANT" != *" $name "* ]]; then continue; fi
  if [ $# -eq 0 ] && [[ "$ONLY_WHEN_NAMED" == *" $name "* ]]; then continue; fi
  if [ "$mode" != "$MODE" ]; then stop_server; start_server "$mode" || exit 3; MODE=$mode; fi
  echo "--- $name (seed: $profile)"
  start=$SECONDS
  log="$LOGS/$name.log"
  if ! (cd "$HERE" && node seed.mjs "$profile" </dev/null) >"$log" 2>&1; then
    ROWS+="$name|-|-|$((SECONDS - start))|SEED FAILED"$'\n'; FAILED_SUITES=$((FAILED_SUITES + 1)); tail -5 "$log"; continue
  fi
  (cd "$HERE" && timeout 1200 node "$file" </dev/null) >>"$log" 2>&1
  rc=$?
  line=$(grep -E '^RESULT pass=' "$log" | tail -1)
  if [ -n "$line" ]; then
    p=$(echo "$line" | sed -E 's/.*pass=([0-9]+).*/\1/'); f=$(echo "$line" | sed -E 's/.*fail=([0-9]+).*/\1/')
  else
    p="-"; f="-"
  fi
  if [ "$rc" = 0 ] && [ "$f" = 0 ]; then res=PASS; else res=FAIL; FAILED_SUITES=$((FAILED_SUITES + 1)); fi
  ROWS+="$name|$p|$f|$((SECONDS - start))|$res"$'\n'
  if [ "$res" = FAIL ]; then grep -E '^(FAIL|FAILED:)' "$log" | head -15; [ "$p" = "-" ] && tail -8 "$log"; fi
done <<<"$SUITES"

echo
printf '%-22s %6s %6s %6s  %s\n' SUITE PASS FAIL SECS RESULT
printf '%s' "$ROWS" | while IFS='|' read -r n p f s r; do [ -n "$n" ] && printf '%-22s %6s %6s %6s  %s\n' "$n" "$p" "$f" "$s" "$r"; done
echo
if [ "$FAILED_SUITES" = 0 ]; then echo "ALL SUITES PASSED"; else echo "$FAILED_SUITES suite(s) failed"; fi
[ -n "${E2E_LOGS:-}" ] && echo "logs: $LOGS"
exit $((FAILED_SUITES > 0 ? 1 : 0))
