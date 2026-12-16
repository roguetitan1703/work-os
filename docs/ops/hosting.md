# Hosting: Work OS on EC2 (phase 5)

Work OS moves from Vercel (paused 2026-10-19) to Delpat's EC2 server (a t4g.small, arm64, shared with other apps) at
**https://work.delpat.in**. Data stays on MongoDB
Atlas. Akash runs the server side with Om. This is the whole runbook, in order; the files it installs are in `deploy/`.

| File | What |
|---|---|
| `deploy/preflight.sh` | read-only report on the box before anything is installed (section 1) |
| `deploy/caddy/work-os.caddy` | the Caddy site (the box serves with Caddy): client address header, streams flushed at once, 10 MB bodies, HSTS; imported, adds one site only (section 5) |
| `deploy/nginx/work-os.conf`, `work-os-default-deny.conf` | the same for a box that serves with nginx (alternative, section 5) |
| `deploy/systemd/work-os.service` | the app (`next start` on 127.0.0.1:`WORK_OS_PORT`, default 3100), with its own Node 22 and memory caps |
| `deploy/systemd/work-os-discord.service`, `deploy/discord-gateway.mjs` | the Discord live listener: plain Node 22, holds the gateway connection as the bot and posts new messages and reactions to `/api/discord/gateway` on this box (with `CRON_SECRET`); stops quietly when `DISCORD_BOT_TOKEN` is not set |
| `deploy/systemd/work-os-alerts.{service,timer}` | the alert check every 15 minutes (was cron-job.org); the same run makes the next copy of recurring tasks and closes bug-channel reports that have been Blocked with no news for 7 days |
| `deploy/systemd/work-os-backup.{service,timer}` | nightly encrypted `mongodump` to Cloudflare R2 (section 11) |
| `deploy/env.template` | every variable the server needs, names only |
| `deploy/backup-env.template` | the backup's own env file (`/etc/work-os/backup-env`; section 11) |
| `.github/workflows/server-build.yml` | builds `.next` on an arm64 GitHub runner and publishes it (section 7) |
| `.github/workflows/checks.yml` | runs `npm run check` on every push to dev and master; not part of the gate until a person has seen its first green run (AGENTS.md, Checks) |
| `deploy/deploy.sh` → `work-os-deploy` | fetch, download and check the build, `npm ci --omit=dev --ignore-scripts`, seal, switch, restart, health check, automatic rollback |
| `deploy/fresh-build-secrets.mjs` → `work-os-fresh-secrets.mjs` | gives a downloaded build fresh secrets (section 7) |
| `deploy/cron-alerts.sh` → `work-os-cron-alerts`, `deploy/backup.sh` → `work-os-backup` | what the timers run |
| `deploy/env.sh` → `work-os-env.sh` | the env-file loader the scripts share |
| `scripts/cutover.sh` → `work-os-cutover` | the one-time move to multi-user data (dry run by default) |

**Who runs what.** Root runs only root-owned copies of these scripts in `/usr/local/sbin` (the names after →), never
anything from a release: a release is written by the build user and by every npm package's install script.
- `workos-build` fetches, unpacks the build and installs packages (and builds, with `--build-here`). It cannot read
  `/etc/work-os/env`.
- `workos` runs the app, the alerts timer and the cut-over's node steps. It can write only the live release's
  `.next/cache`.
- `workos-backup` runs the backup and the cut-over's dump (section 11). It owns `/var/backups/work-os` (0700) and reads
  only `/etc/work-os/backup-env`; `workos` can read neither.
- Root restarts the app, moves the `current` symlink and edits the env file (cut-over step 6).

**Tested so far:**
- the cut-over chain end to end on a throwaway database (below), and `/api/live`;
- a release made the way the box makes one (2026-10-23, Windows, Next 16.2.4): the repo unpacked from git, a `.next`
  built elsewhere copied in with its `.next/node_modules` links pointing at the release's own `node_modules`, and
  `npm ci --omit=dev`; `next start` answered `/api/live` and `/login` 200 and a sign-in reached the database, also
  with the `typescript` package removed;
- `deploy.sh`'s tarball checks with fake builds (wrong commit, CPU, Node, extra files, no BUILD_ID) and its link
  rules; its attestation check with a real GitHub attestation, logged out of GitHub: accepted for the right repo,
  workflow, commit and branch, refused for another repo's build, another commit, another branch, a changed file and
  a broken bundle;
- the build's fresh secrets (section 7): after the script, the published preview id no longer revalidates or
  bypasses anything, and the app runs with `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` (every e2e suite sets it);
- the Caddy site with Caddy 2.11.7 (plain HTTP on a test port, a stub app behind it): a client's own `X-Real-IP`,
  `X-Forwarded-For` and `x-workos-client-ip` never reach the app, HSTS is set and `Server` dropped, `/api/cron/`
  answers 404 without reaching the app, an 11 MB body gets 413 and a 9 MB one passes, a stream's first event arrives
  at once (not when the response ends) and is not compressed;
- `deploy.sh`'s Atlas guard against sample env files (local, docker and plain `mongodb://` addresses, a
  `MONGO_*_URI` name, quotes, `export`, `ALLOW_NON_ATLAS`);
- `deploy.sh`'s tarball listing check (symlinks out of the release or outside `.next/node_modules`, hard links,
  devices) and the sealing of a release (root's tree, no group/other write, the app's cache, `.prepared`, a
  `.prepared` the build user wrote) with stub users;
- the app started from a release made with `npm ci --omit=dev --ignore-scripts` (pages, the image optimizer: sharp).

**Not tested** (no Linux server, nginx or systemd on the dev PC): the Caddy site with TLS and inside the box's own
Caddyfile, the nginx site, the systemd units and their memory caps under real load, `deploy.sh` as a whole,
`preflight.sh`, `backup.sh`, `cron-alerts.sh` and the Server build workflow (it first runs on the first push to
`master`) were only syntax-checked. Expect small fixes on the first real run; fix them in the repo.

## 1. The server (Akash)

Work OS goes on Delpat's existing EC2 server: a **t4g.small** (2 vCPU **ARM64 Graviton**, 2 GiB), with an Elastic IP and
one volume already, **shared with other apps**. Nothing about it (instance id, IP, internal names) goes in this repo:
it is public. Placeholders below: `<ops email>`, `<bucket>`, `<your IP>`.

**What is on it already** (2026-10-23; the details went to Om privately): Ubuntu 24.04 aarch64; 1.8 GiB RAM, most of
it in use, and a 2 GiB swapfile already partly used; a few GB of disk free; a system Node 20 that other apps run on;
Docker containers, among them a MongoDB on 27017; **Caddy** on :80 and :443; port 3000 and several others taken.
So Work OS:
- listens on **127.0.0.1:3100** (`WORK_OS_PORT`);
- runs its **own Node 22** from `/opt/work-os/node` (section 2) and never touches the system Node or PM2;
- is one more **Caddy site**, imported into the existing Caddyfile (section 5);
- uses **Atlas only**: never the docker MongoDB on 27017 (`work-os-deploy` wants an Atlas `MONGODB_URI`);
- is capped in memory (section 6) and keeps **one release** on disk (section 7); a deploy needs 1.5 GB free under
  `/srv`;
- keeps **no local backups** by default (`BACKUP_KEEP_LOCAL=0`; the dump goes to R2 encrypted, section 11).

The box is already **swap-heavy**: the memory Work OS takes comes partly out of what the other apps now hold in RAM.
Expect it to get slower for everyone, not to fail; watch `free -m` and `systemctl status work-os` the first week,
and talk to Om before Work OS takes more (docs/ops/cpu.md).

**First, the pre-flight** (read-only; changes nothing, prints no secrets):

```bash
curl -fsSLO https://raw.githubusercontent.com/roguetitan1703/work-os/master/deploy/preflight.sh
sudo bash preflight.sh          # or without sudo: the same minus the process behind each port
```

It reports the CPU type, OS, RAM, swap, disk, cgroup v2, Node (the system one and Work OS's own), Caddy (sites and
imports in the Caddyfile) and nginx if present, the ports in use, users, and whatever Work OS would create that
already exists. Read it before installing anything, and send it to Om **privately**: it describes the other apps on
the box (their sites, ports, users and services), so never paste it into a public issue, the repo or a shared chat.
What to look for:
- **Port 3100** taken by another app: set `WORK_OS_PORT` (section 9) and the ports in the Caddy site (section 5) to
  a free one.
- **Caddy** already serving `work.delpat.in`, or already importing a `work-os.caddy`: stop and ask Om.
- **Under 1.5 GB free** under `/srv`: a deploy refuses to start; free space first (not the other apps').
- **Under 400 MB available** with the other apps running: the app's cap is 480 MB (section 6); ask Om before going
  on.

**The shared box, what Work OS adds and touches:**
- Users `workos`, `workos-build` and `workos-backup`; folders `/srv/work-os`, `/opt/work-os`, `/etc/work-os`; scripts
  `/usr/local/sbin/work-os-*`; units `work-os.service`, `work-os-alerts.*` (and `work-os-backup.*`, enabled by
  section 11). All named `work-os`, so nothing collides; the pre-flight says if any exists already.
- One Caddy site file, `/etc/caddy/sites/work-os.caddy` (the site `work.delpat.in` only), and one `import` line in
  the existing Caddyfile. No global options, no other site touched; Caddy is reloaded, never restarted.
- One app process on 127.0.0.1:3100, never opened in the security group.
- The box's CPU credits and memory, which every app on it shares (docs/ops/cpu.md "Graviton, shared").
- **No ufw on a shared box.** `ufw enable` blocks every port not allowed first, including the other apps' ports. The
  security group is the firewall: inbound 443 and 80 from anywhere (Caddy needs 80 for certificates and redirects),
  22 from Delpat's office/VPN addresses only. If ufw is already on (the pre-flight says), Work OS needs nothing new
  in it: Caddy already has 80 and 443.

**Swap:** the box has a 2 GiB swapfile already; leave it. (On a box without one: 2 GiB as a safety net for the running
apps, not for builds, made with `fallocate`, `mkswap`, `swapon` and a line in `/etc/fstab`. Don't change
`vm.swappiness` on a shared box without its owners.)

**CPU credits:** standard mode (decided; unlimited bills the burst). A t4g.small earns the same as a t3.small (20% of
each vCPU), and the other apps spend from the same balance (docs/ops/cpu.md).

**DNS:** `work.delpat.in A <the Elastic IP>`.

**Backups.** Atlas is the free M0 tier: no snapshots, no point-in-time restore, so the nightly dump is the only
backup. It goes encrypted to a Cloudflare R2 bucket (section 11). Om provides: the R2 bucket, an API token for it,
and an age key pair (the private half stays with Om).

## 2. Software

The box is **arm64** (`uname -m` says `aarch64`). Everything Work OS needs has arm64 builds (checked 2026-10-23
against `package-lock.json`):
- Node 22 (NodeSource and the Node.js tarballs both ship `linux-arm64`).
- npm packages with native parts, all with a `linux-arm64-gnu` package in the lockfile: Next's SWC
  (`@next/swc-linux-arm64-gnu`, needed at runtime to load `next.config.ts`), `sharp` (`@img/sharp-linux-arm64`;
  optional, and unused: the app has no `next/image`), and, for builds only, tailwind's `oxide`, `lightningcss` and
  `unrs-resolver` (eslint). Install scripts: `sharp`, `msw` (a dependency of shadcn), `unrs-resolver`; none is
  x64-only. The worker (`worker/`) runs on people's PCs, not here.
- MongoDB Database Tools (`mongodump`/`mongorestore`): an `arm64` .deb for Ubuntu (and an `aarch64` rpm for Amazon
  Linux 2023).
- age (backups, section 11): Ubuntu's `age` package exists for arm64 (`sudo apt-get install -y age`). The aws CLI v2
  (arm64 zip from AWS) is also needed for the R2 upload.

Nothing found that is x64-only. The thing to get right is that **native packages match the machine**: they are
installed on the box by `npm ci --omit=dev` (section 7), never copied from a build made on another kind of machine.

**Node 22 for Work OS only.** The system Node (20) belongs to the other apps and stays as it is: no NodeSource, no
`apt install nodejs`, no `n`/`nvm` for root. Work OS gets the official tarball, pinned and checked, under `/opt`;
the unit, `work-os-deploy` and `work-os-cutover` use `/opt/work-os/node/bin/node` and never the one on `PATH`.

```bash
V=v22.23.4
F=node-$V-linux-arm64.tar.xz
cd /tmp && curl -fsSLO --proto '=https' https://nodejs.org/dist/$V/$F
# sha256 from https://nodejs.org/dist/v22.23.4/SHASUMS256.txt (checked 2026-10-23); it must print "OK"
echo "6287aa46b6c375d816e63ae66d024fbbfd70404825aabdfdf898a970871d2f4b  $F" | sha256sum -c
sudo install -d -o root -g root -m 0755 /opt/work-os
sudo tar -xJf $F -C /opt/work-os --no-same-owner      # /opt/work-os/node-v22.23.4-linux-arm64, owned by root
sudo ln -sfn /opt/work-os/node-$V-linux-arm64 /opt/work-os/node
rm $F
/opt/work-os/node/bin/node -v && /opt/work-os/node/bin/node -p process.arch    # v22.23.4, arm64
node -v                                                                         # the system Node, still v20
```

A Node update for Work OS: the same lines with the new version and its sha256 from that version's `SHASUMS256.txt`
(and, to match, `node-version` in `.github/workflows/server-build.yml` and `.github/workflows/checks.yml`), then `sudo systemctl restart work-os`. The
old folder can go once the app runs on the new one. The deploy refuses a Node under `/opt/work-os/node` that is not
22.x, and a build whose Node major differs from it.

The rest:

```bash
sudo apt-get install -y git
# GitHub CLI, only to verify build attestations offline (section 7 has the apt lines; it has arm64 packages)
```

Caddy is already installed and running; Work OS needs nothing more from it. MongoDB Database Tools (`mongodump`) are
for backups and the cut-over's safety copy (section 11): the `ubuntu2404-arm64` .deb from
https://www.mongodb.com/try/download/database-tools.

## 3. Atlas

Atlas → Network Access → **add the Elastic IP** (`/32`), with a comment "work.delpat.in EC2". Remove `0.0.0.0/0` if it
is there (Vercel needed it); keep only what still needs access (Om's own IP for scripts, if wanted). Use a database
user that has `readWrite` on `workos` only.

## 4. User, folders, code, environment

```bash
# the app's user (no home, no shell) and the build user (its own home for the npm cache; not in group workos)
sudo adduser --system --group --no-create-home --home /nonexistent workos
sudo adduser --system --group --home /var/lib/workos-build workos-build
sudo install -d -o root -g root -m 0755 /srv/work-os
sudo install -d -o root -g root -m 0755 /srv/work-os/releases   # root's: the build user only fills a release folder
sudo install -d -o workos-build -g workos-build -m 0755 /srv/work-os/repo   # /srv/work-os is root's
sudo -u workos-build git clone https://github.com/roguetitan1703/work-os.git /srv/work-os/repo
sudo install -d -m 0750 -g workos /etc/work-os
sudo install -m 0640 -g workos /srv/work-os/repo/deploy/env.template /etc/work-os/env
sudo nano /etc/work-os/env      # fill in; see Environment below

# root-owned scripts: what root (and the timers) run. Re-run these lines after a change to deploy/ or
# scripts/cutover.sh, having read the diff.
D=/srv/work-os/repo/deploy
sudo install -o root -g root -m 0755 $D/deploy.sh /usr/local/sbin/work-os-deploy
sudo install -o root -g root -m 0755 $D/update.sh /usr/local/sbin/work-os-update
sudo install -o root -g root -m 0755 $D/cleanup-cutover.sh /usr/local/sbin/work-os-cleanup-cutover
sudo install -o root -g root -m 0644 $D/fresh-build-secrets.mjs /usr/local/sbin/work-os-fresh-secrets.mjs
sudo install -o root -g root -m 0755 $D/backup.sh /usr/local/sbin/work-os-backup
sudo install -o root -g root -m 0755 $D/cron-alerts.sh /usr/local/sbin/work-os-cron-alerts
sudo install -o root -g root -m 0644 $D/env.sh /usr/local/sbin/work-os-env.sh
sudo install -o root -g root -m 0755 /srv/work-os/repo/scripts/cutover.sh /usr/local/sbin/work-os-cutover
```

Where the builds come from (section 7), fixed once by root; deploys never read it from the build user's git remote:

```bash
echo 'GITHUB_REPO=roguetitan1703/work-os' | sudo tee /etc/work-os/deploy.conf >/dev/null
sudo chown root:root /etc/work-os/deploy.conf && sudo chmod 0644 /etc/work-os/deploy.conf
```

The repo is public and needs no credentials to clone.

## 5. TLS and Caddy

The box serves its other sites with **Caddy**: Work OS **adds** one site file and one `import` line, and touches
nothing else. Never replace the Caddyfile, never `systemctl restart caddy` (a reload keeps the other sites up and
keeps the old config if the new one fails), and never reload a config that fails `caddy validate`.

```bash
sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile   # must pass BEFORE we add anything
sudo cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.before-work-os         # to undo
sudo install -d -o root -g root -m 0755 /etc/caddy/sites
sudo install -o root -g root -m 0644 /srv/work-os/repo/deploy/caddy/work-os.caddy /etc/caddy/sites/work-os.caddy
# WORK_OS_PORT is not 3100? Change the two "127.0.0.1:3100" in /etc/caddy/sites/work-os.caddy.
printf '
import /etc/caddy/sites/work-os.caddy
' | sudo tee -a /etc/caddy/Caddyfile >/dev/null   # at the end, its own line
sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl reload caddy
journalctl -u caddy -n 30 --no-pager      # "certificate obtained successfully" for work.delpat.in
```

The `import` goes at the end of the Caddyfile on a line of its own, outside every other site's braces. If
`caddy validate` fails after adding it, put the copy back (`sudo cp /etc/caddy/Caddyfile.before-work-os
/etc/caddy/Caddyfile`) and stop. Likely causes: the Caddyfile has no such import path or a global block that
conflicts, or another site already serves `work.delpat.in`. Caddy gets the certificate itself once DNS points here
(ports 80 and 443 open); there is no certbot.

What the site does, and why (comments in the file say the same):
- `X-Real-IP` set to the address Caddy saw, replacing what the client sent; Caddy also replaces `X-Forwarded-For`
  (it trusts no proxy in front of it) and sets `X-Forwarded-Proto`. The app reads them only with `TRUST_PROXY=1`
  (sign-in rate limits per IP, `docs/ops/auth.md`). The client's `x-workos-client-ip` (the header Better Auth reads) is
  dropped.
- `flush_interval -1`: pages stream (Suspense), MCP answers with server-sent events, and the push streams send an
  event at a time (section 12). No `encode`: Next compresses pages itself, and the streams must not be held back.
- `request_body max_size 10MB`: server actions and MCP calls are small; note files go straight to blob storage.
- HSTS (a year), and no `Server` header.
- `/api/cron/` answers 404 from outside. The timer calls the app on 127.0.0.1:`WORK_OS_PORT` directly; the route
  takes the secret only as a header (`?key=` in the URL is no longer accepted: it would land in logs).
- **No per-address rate limits.** The nginx site limits `/api/auth/` to 30 a minute per address and streams to 20 per
  address; stock Caddy has no rate limiting (it needs a plugin, i.e. a rebuilt Caddy for the whole box). What still
  limits: Better Auth's own limits per address and per account, and the app's stream caps (10 per person, 2 per
  computer). Decision for Om: enough, or a Caddy with the rate-limit plugin (it changes the other apps' Caddy).

### The nginx alternative

For a box that serves with nginx instead, `deploy/nginx/work-os.conf` does the same plus the per-address limits.
It too only adds (no default server, nothing at the http level), with the certificate from certbot:

```bash
sudo nginx -t                   # must pass BEFORE we add anything; if not, stop: the other apps' config is broken
sudo certbot certonly --nginx -d work.delpat.in -m <ops email> --agree-tos -n
sudo cp /srv/work-os/repo/deploy/nginx/work-os.conf /etc/nginx/sites-available/work-os
sudo ln -s /etc/nginx/sites-available/work-os /etc/nginx/sites-enabled/work-os
# WORK_OS_PORT is not 3100? Change "server 127.0.0.1:3100;" in the upstream to the same port.
sudo nginx -t && sudo systemctl reload nginx
sudo certbot renew --dry-run    # renewal works with our site in place
```

If `nginx -t` fails after adding the site, `sudo rm /etc/nginx/sites-enabled/work-os` puts the box back as it was.
Likely causes on a shared box: a version older than 1.19.4 (no `ssl_reject_handshake`, only in the opt-in file),
another site already using a name starting `work_os_`, or the Let's Encrypt include files missing (certbot made the
certificate without its nginx plugin).

**Opt-in: dropping unknown names.** `deploy/nginx/work-os-default-deny.conf` makes nginx close connections for names
it does not serve and for the bare IP (444 on 80; on 443 the TLS handshake is refused, so no certificate is shown).
It becomes the default server for **every** site on the box, so install it only if no other app is or relies on
being the default (a `www.` alias nobody listed, a health check by IP), and only after asking the other apps' owners.
nginx refuses two default servers on one port: if the pre-flight lists a `default_server` already, leave it out.
Without it, a request to the IP or an unknown name gets whatever site nginx loads first, as before Work OS. If
Work OS is the **only** site on port 443, that first site is Work OS: the bare IP and any name pointed at the box then
show the Work OS sign-in page (with the work.delpat.in certificate, so browsers warn). Harmless (everything behind
it still needs a session), but if that matters, install the opt-in file, or make sure another site is the default.

What the nginx site does, and why:What the site does, and why:
- `X-Real-IP $remote_addr` and `X-Forwarded-For $remote_addr`, both overwritten, so a client cannot pick its own
  address. The app reads them only with `TRUST_PROXY=1` (sign-in rate limits per IP, `docs/ops/auth.md`).
- WebSocket upgrade headers on every path (the map is `$work_os_connection_upgrade`: the usual `$connection_upgrade`
  name is often defined by another site already, and nginx refuses a variable defined twice).
- `proxy_buffering off`: pages stream (Suspense) and MCP answers with server-sent events (Next's self-hosting guide).
- `client_max_body_size 10m`: server actions and MCP calls are small; note files go straight to blob storage.
- `server_tokens off` and the 429 status for its limits are set inside its own server blocks, not for the whole box.
- `listen 443 ssl http2`: works on nginx 1.18 to 1.24 (Ubuntu 22.04/24.04) and later (1.25.1+ warns that `http2 on;`
  is the new form, which older versions reject).
- `/api/auth/`: at most 30 requests a minute per address (burst 20), on top of Better Auth's own limits. Zones are
  named `work_os_*`.
- `/api/cron/`: localhost only. The timer calls the app on 127.0.0.1:`WORK_OS_PORT` directly; the route takes the
  secret only as a header (`?key=` in the URL is no longer accepted: it would land in logs).

## 6. The app (systemd)

**systemd, not pm2:** it is already on the box, starts the app at boot, restarts it, keeps logs in journald, sandboxes
it (read-only system, own user), and runs the crons and backups as timers too. pm2 would add a global npm daemon and a
second log and startup system for the same job. (`ecosystem.config.js` in the repo is Om's local Windows setup only.)

```bash
sudo cp /srv/work-os/repo/deploy/systemd/work-os*.service /srv/work-os/repo/deploy/systemd/work-os*.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable work-os                     # started by the first deploy
sudo work-os-deploy                               # fetch the build and start (section 7)
sudo systemctl enable --now work-os-alerts.timer   # work-os-backup.timer comes after section 11's setup
systemctl list-timers 'work-os*'
```

The unit runs `/opt/work-os/node/bin/node … next start -H 127.0.0.1 -p $WORK_OS_PORT` (default 3100) as `workos`
from `/srv/work-os/current`, with `/etc/work-os/env`, in a read-only system where the only writable path is that
release's `.next/cache`.
On stop it sends SIGTERM and waits 30 s, so in-flight requests and `after()` work (alert flushes) finish.

**Memory.** The box has 1.8 GiB for every app and already leans on swap, so the unit caps Work OS:
- heap 288 MB (`NODE_OPTIONS=--max-old-space-size=288`): the app peaked at 216 MB of heap and 356 MB RSS with 20
  people (docs/ops/cpu.md), measured with a 1024 MB cap; 288 is that peak plus a third;
- `MemoryHigh=380M`: past it the kernel takes memory back from Work OS first (it slows down, it is not killed);
- `MemoryMax=480M`: past it the app is killed and systemd starts it again (`Restart=always`); people see a few
  seconds of errors and their pages reconnect.

These are estimates from a load test on a PC, not measured on the box. In the first weeks watch
`systemctl status work-os` (the `Memory:` line, against high and max) and `journalctl -u work-os | grep -i
'heap\|oom'`. If the app hits them under normal use, raise all three together (e.g. 384 / 480M / 600M) after
checking with Om what the other apps can spare. Alone on a box: heap about half its memory, no caps.

Logs: `journalctl -u work-os -f`, `journalctl -u work-os-alerts`, `journalctl -u work-os-backup`.

## 7. Deploying

```bash
sudo work-os-deploy                              # origin/master
sudo work-os-deploy <commit>                     # an older master commit whose build is still published
sudo work-os-deploy <ref> --artifact <file>      # a build made on another arm64 machine (below)
sudo work-os-deploy <ref> --build-here           # last resort: build on the box
```

### The build: made off the box

The box does not build Work OS. A Next build wants 1.5 GB or more for a few minutes, and the box has 1.8 GiB shared
with other apps and is already deep in swap: building there would push them further into swap or wake the OOM
killer. So the build is made elsewhere **for the
same CPU type (arm64)**, and the box only installs the runtime packages.

1. **GitHub Actions** (`.github/workflows/server-build.yml`, "Server build") runs on every push to `master`, and by
   hand (Actions → Server build → Run workflow, on `master`; it builds the commit it runs on, nothing else). Two jobs:
   - **build** (read-only token; checkout keeps no credentials): on an `ubuntu-24.04-arm` runner, in the folder a
     release has on the server (`/srv/work-os/releases/<commit>`), `npm ci` and `npm run build` with no variables
     (none are needed at build time). It packs `work-os-<commit>.tar.gz` (the `.next` folder without its cache, plus
     `REVISION`, `BUILD_ARCH` and `BUILD_NODE`) and its `.sha256`, and hands them on as a workflow artifact.
   - **publish** (the only job that can write; it runs no repository code and no npm): takes the artifact, makes a
     signed **build provenance attestation** for the tarball (`actions/attest-build-provenance`: GitHub's Sigstore
     certificate names the repo, the workflow, the commit, the branch and a GitHub-hosted runner), and adds the
     tarball, `.sha256` and the attestation (`.sigstore.json`) to the repo's **builds** pre-release. A file already
     there is never replaced. It keeps the newest 20 builds.

   Every action is pinned to a full commit SHA (the version is in a comment beside it). Arm64 runners are free for
   public repos; the downloads are public, so the box needs no GitHub credentials.
2. **`work-os-deploy`** downloads the three files for the commit it deploys over HTTPS only
   (`https://github.com/<GITHUB_REPO>/releases/download/builds/…`, `GITHUB_REPO` from root's `/etc/work-os/deploy.conf`,
   never from the build user's git remote) into root's own 0700 folder, and before unpacking anything checks:
   - the SHA-256;
   - the attestation, offline (`gh attestation verify --bundle`, no GitHub login): made by
     `<GITHUB_REPO>/.github/workflows/server-build.yml`, from exactly the commit the box's git says it is deploying
     (`--source-digest`), on `refs/heads/master` (`--source-ref`), on a GitHub-hosted runner
     (`--deny-self-hosted-runners`). So a build from a branch, another repo, a fork or a changed file is refused;
   - that the tarball holds only `.next/…`, `REVISION`, `BUILD_ARCH` and `BUILD_NODE`, with no `..`, and, from its
     listing (`tar -tvzf`) before anything is written: only files, folders and symlinks (no hard links, devices or
     fifos), each symlink in `.next/node_modules` and pointing into this release's `node_modules`.

   Then `workos-build` unpacks the commit from git into `/srv/work-os/releases/<commit>`, the build over it, and the
   checks go on:
   - its only symlinks are in `.next/node_modules` and point into this release's `node_modules`. Next keeps some
     packages external (mongodb, @blocknote/*) and links them there by the absolute path of the folder it was built
     in, which is why the workflow builds in `/srv/work-os/releases/<commit>`;
   - `REVISION` is the commit being deployed, `BUILD_ARCH` this machine's (`aarch64`), `BUILD_NODE` this machine's
     Node major version;
   - the build gets **fresh secrets** (next section);
   - **`npm ci --omit=dev --ignore-scripts`**: the runtime packages for this machine, native parts included (Next's
     SWC, which loads `next.config.ts`; sharp's prebuilt binary comes as an optional package, its install script only
     checks for it). No package's install script runs. It runs at low priority in its own memory cgroup
     (`BUILD_MEMORY_MAX`, default 1200M), so it cannot push the other apps out.

   Then root **seals** the release: it stops anything `workos-build` still runs, refuses hard links, gives the whole
   tree to root (`chown -R -P -h`: links themselves, never followed), removes group/other write and set-id bits, and
   refuses a `.next` that is a link. Only then does root make the app's cache (`.next/cache`, `workos`, 0700) and
   write `.prepared` (the commit). `/srv/work-os/releases` is root's, so the build user cannot swap a release folder
   for a link. A folder whose `.prepared` is missing, not root's, names another commit, or whose tree has anything
   not root's or writable by others (outside the cache), is wiped and started over by the next deploy.
   `workos-build` runs nothing but these deploy steps (the deploy stops its processes).
3. If the build for that commit is not there yet (the run takes about 5 minutes after a push) or failed, the deploy
   says `NO BUILD for <commit>` and changes nothing. Wait for the run, or look at it in the repo's Actions tab. A
   commit that is not on `master` has no build the box accepts: merge first.

**`gh` on the box** (for the attestation check; it never logs in):

```bash
# GitHub CLI's apt repository (has arm64): https://github.com/cli/cli/blob/trunk/docs/install_linux.md
sudo mkdir -p -m 755 /etc/apt/keyrings
curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg | sudo tee /etc/apt/keyrings/githubcli-archive-keyring.gpg >/dev/null
sudo chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" | sudo tee /etc/apt/sources.list.d/github-cli.list >/dev/null
sudo apt-get update && sudo apt-get install -y gh
```

Instead of `gh`, `cosign verify-blob` checks the same bundle (`--bundle work-os-<commit>.tar.gz.sigstore.json
--certificate-oidc-issuer https://token.actions.githubusercontent.com --certificate-identity
https://github.com/<GITHUB_REPO>/.github/workflows/server-build.yml@refs/heads/master`, plus the commit in
`--certificate-github-workflow-sha`); `deploy.sh` uses `gh`, so that would be a change to it.

**Another arm64 machine** (a Graviton dev box, an Apple Silicon Mac in an `arm64` Linux container, a Raspberry Pi 5
with 8 GB): the same steps as the build job. The release folder path must be the same as on the server (the links
above), Node the same major version, and the OS Linux on arm64 (`uname -m` = `aarch64`):

```bash
SHA=$(git rev-parse HEAD); REL=/srv/work-os/releases/${SHA:0:12}
sudo mkdir -p $REL && sudo chown $USER $REL && git archive $SHA | tar -x -C $REL && cd $REL
npm ci && NEXT_TELEMETRY_DISABLED=1 npm run build
echo $SHA > REVISION && uname -m > BUILD_ARCH && node -v > BUILD_NODE
tar -czf ~/work-os-${SHA:0:12}.tar.gz --exclude=.next/cache .next REVISION BUILD_ARCH BUILD_NODE
# copy it to the server, then: sudo work-os-deploy $SHA --artifact ~/work-os-${SHA:0:12}.tar.gz
```

Such a build has no attestation: `--artifact` copies the file into root's folder (mode 0600) and checks that copy
like a download, except the attestation (it says it is trusting you). If a `.sigstore.json` lies beside the file (a
build downloaded by hand), that is verified as above.

The dev PC (Windows, x64) cannot make this build: the deploy refuses a build whose `BUILD_ARCH` is not the
machine's, because a build made on another platform is not checked to run here. (Emulating arm64 with Docker
`--platform linux/arm64` works but takes far longer; use the workflow.)

**`--build-here`** (last resort, e.g. GitHub down): `npm ci` and `npm run build` on the box, with `NEXT_BUILD_CPUS=1`,
a 1.5 GB heap, low priority and its own memory cgroup (1200M plus up to 2G of swap). On this box that means pushing
the other apps into swap for many minutes: ask Om first. Slow; do it at a quiet hour. If it runs out of memory only the build stops; the app keeps serving the
old release. A build made on the box keeps its own secrets (they were never published).

### Updating

One command on the server brings it to the latest `master`:

```bash
sudo work-os-update
```

**Nightly at 03:00 IST** (`deploy/systemd/work-os-update.{service,timer}`): the same `work-os-update`, so master is live by morning whenever its build exists; a push with no build yet changes nothing that night (`NO_BUILD_EXIT=0`). `npm run build` runs `prebuild` first (the scope, words and owners checks); when one fails there is no build, so nothing deploys that night and nothing alerts. Run `npm run check` before pushing master. Install once: `sudo cp /srv/work-os/current/deploy/systemd/work-os-update.{service,timer} /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable --now work-os-update.timer`; check with `systemctl list-timers work-os-update.timer` and `journalctl -u work-os-update`. Rule that follows: push to master only what may go live that night.

`work-os-update` (`deploy/update.sh`) fetches `origin/master`; if that commit is already live it stops. Otherwise it
looks for its build in the `builds` release (GitHub Actions; `work-os-deploy` checks the attestation), then in the
`manual-builds` release (a PC build, checked against the `.sha256` uploaded with it), and hands it to
`work-os-deploy`, which installs, switches and rolls back on a failed start. No build yet: it says so and changes
nothing. It never re-installs the root-owned scripts: when `deploy/` or `scripts/cutover.sh` changed it lists them,
and you re-run the install lines in section 4 after reading the diff.

### Building on a PC

When GitHub Actions cannot run (2026-10-25: the account was locked over billing) and the box is too small to build
(a `--build-here` build was OOM-killed at its 1.2 GB cap), build on a PC in WSL (Ubuntu) instead:

```bash
# 1. On Windows (PowerShell or Git Bash, Windows node), in a checkout, after git fetch: sign the worker of the commit
node scripts/worker-signing-key.mjs sign --ref origin/master --out-dir C:/Users/<you>/Downloads
# 2. In WSL, from a clone of the repo: build; it picks up the signature from the same folder
sudo bash scripts/build-artifact.sh origin/master /mnt/c/Users/<you>/Downloads
```

It does what the workflow does: a clean clone of the public repo, the commit at `/srv/work-os/releases/<commit>`,
`npm ci`, `npm run build` on Node 22, and `work-os-<commit>.tar.gz` plus its `.sha256`. Copy both to the server (e.g.
uploaded to a release and fetched with `curl`), check the SHA-256 there against the one the PC printed, then
`sudo work-os-deploy <commit> --artifact work-os-<commit>.tar.gz`. It has no attestation, so the deploy says
"deploying it on your word". The PC is x86_64 and the box arm64: `deploy.sh` accepts a build from another CPU type only
when `.next` holds no native code (`*.node`, `*.so`); `.next` is JavaScript and links, and npm ci installs the box's
own native packages.
Step 1 signs the worker release with the key kept under DPAPI for Om's Windows account; the WSL build (which runs
`npm ci` and `next build` as root) never sees the key. It prints the worker files changed since the last signed
release, sets the release version from the commit's time (`YYYYMMDD.HHMMSS` UTC) and writes
`worker-signature-<commit12>.json`; step 2 checks that file against the commit's worker and puts it into the tarball as
`.next/worker-signature.json`, so downloaded workers update themselves to it (docs/ops/launcher.md "Self-update"). Without
it the build prints a warning and is unsigned.
GitHub Actions builds never hold the key: for them, sign with `node scripts/worker-signing-key.mjs sign` and commit
`worker/bundle/signature.json` before the merge to master.

### The build's secrets

A Next build writes secrets into `.next`, and the published tarball shows them to anyone:
- `prerender-manifest.json` → `preview`: `previewModeId`, `previewModeSigningKey`, `previewModeEncryptionKey`. The id
  is also what the `x-prerender-revalidate` header and the `__prerender_bypass` (draft mode) cookie must carry: with
  the published id, anyone could force static routes to re-render or bypass their cache. `next start` reads these
  from the file and no environment variable replaces them, so **`deploy.sh` gives every downloaded build fresh random
  ones** (`deploy/fresh-build-secrets.mjs`, installed as `/usr/local/sbin/work-os-fresh-secrets.mjs`, run as the
  build user before anything serves the release). It stops the deploy if Next's format changed or an old value is
  still anywhere in `.next`.
- `server/server-reference-manifest.{json,js}` → `encryptionKey`: encrypts the arguments bound into server actions.
  Next 16 uses **`NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`** from the environment before the manifest's
  (`next/dist/server/app-render/encryption-utils.js`, `getActionEncryptionKey`), so it is set in `/etc/work-os/env`
  (section 9) and stays the same across deploys. The script also replaces the manifest's copy, so the published key
  is good for nothing even if the variable were missing.

Checked 2026-10-23 on Next 16.2.4 (a release made the box's way): before, the published id made `/manifest.webmanifest`
and `/icons/192` answer `x-nextjs-cache: REVALIDATED` (header) and `cache-control: private, no-store` (cookie); after
the script, the published id is treated like any random string and only the fresh one works. The e2e runner sets
`NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, so every suite's server actions run with the key from the environment.
After a Next upgrade, check that both are still where the script looks (it stops the deploy if not).

### Switching

While the new release is prepared the old one keeps serving. Then `current` moves to it, the app restarts, and the
script waits up to a minute for `/api/live` and `/login` to answer 200 on 127.0.0.1:`WORK_OS_PORT`. If they don't,
it switches back to the old release (still on disk, so at once), restarts it, removes the failed one and says so. If
the old release does not come up either, it prints `FAILED: the app is DOWN`.

**One release on disk** (Om, 2026-10-23; the disk is short). Both exist only while a deploy runs. Once the new release
answers, the script writes the old one's commit to `/srv/work-os/previous-commit` (root's) and deletes the old
folder. It refuses to start with under 1.5 GB free under `/srv` (`MIN_FREE_MB`): a release (repo, `.next`, runtime
`node_modules`, a few hundred MB), the download and the old release side by side need that. It also refuses a Node under `/opt/work-os/node` that is not 22.x, and a
`MONGODB_URI` (or a `MONGO_*_URI` / `MONGO_*_URL` the app would read) that is not an Atlas address,
`mongodb+srv://….mongodb.net` (Work OS uses Atlas only). That is a guard against a slip, not a guarantee: it reads
`/etc/work-os/env` by name, and `ALLOW_NON_ATLAS=1` in `/etc/work-os/deploy.conf` turns it off. One deploy at a time (a lock). The app never reads `/etc/work-os/env` at build time.

Pushing to `master` builds (Actions); the build goes live at 03:00 IST (the nightly timer runs this command) or when you run it by hand.

**What depends on the Next version** (check after a Next upgrade, e.g. 16.2 to 16.4):
- `work-os.service` starts `node_modules/next/dist/bin/next start -H … -p …`: the path and flags of `next start`.
- `deploy.sh` and the workflow use `.next/BUILD_ID` as "this is a finished build" and leave out `.next/cache`.
- A build runs only with the `node_modules` of the same commit: the tarball and the box's `npm ci --omit=dev` both
  come from that commit's `package-lock.json`, so a Next upgrade needs nothing else. Nothing in the kit pins a Next
  version.
- Next loads `next.config.ts` at `next start` with its SWC binary (or Node's own type stripping), not the
  `typescript` package (tested on 16.2.4 with `typescript` removed; `--omit=dev` still installs it today, as a peer of
  shadcn). Test again after an upgrade: start the app from a release made with `--omit=dev` ("Tested so far" above).
- The links in `.next/node_modules` to external packages (above) are how Next 16.2's Turbopack build does it; if an
  upgrade changes that, the link check in `deploy.sh` says so and the deploy stops before switching.
- Where a build keeps its secrets (`prerender-manifest.json` `preview`, `server-reference-manifest` `encryptionKey`)
  and that `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` wins over the manifest ("The build's secrets" above); the script
  stops the deploy if the format changed.
- The engines field (`node: 22.x`) and `BUILD_NODE`: a Next that needs a newer Node needs Work OS's own Node
  (`/opt/work-os/node`, section 2) first, and the workflow's `node-version`.

**Health:** `GET /api/live` answers `ok` and nothing else, without a session (nginx, systemd and the deploy script
use it; `proxy.ts` does not count it). `GET /api/admin/health` is the full report, for the operator only
(`OPERATOR_EMAILS`): 401 without a session or key, 403 for anyone else.

## 8. Rollback

- **Code:** `sudo work-os-deploy --rollback` deploys the commit in `/srv/work-os/previous-commit` (the one live before
  the current one) exactly like a deploy: its build is **downloaded again** from the `builds` release and checked
  (SHA-256, attestation, contents), `npm ci --omit=dev`, switch, health check. It takes **2 to 3 minutes and needs
  GitHub reachable**; the current release keeps serving until the switch, and if the old one does not come up the
  script goes back to the current one at once. `sudo work-os-deploy --rollback <commit>` (or plain
  `sudo work-os-deploy <commit>`) does the same for any master commit whose build is still published (the newest 20
  builds are kept). A rollback is a deploy, so afterwards `--rollback` points at the release you left. GitHub down and
  the release broken: `--artifact` with a build from elsewhere, or, last resort, `--build-here` (section 7). A
  release that fails its health check during a deploy needs none of this: the old one is still on disk and the
  switch back is instant.
- **Data:** code rollback does not undo a migration. Across the cut-over the only way back is restoring the backup
  taken just before it (section 11), with the old app; once people have used the new version, a restore loses their
  changes since. So: rehearse first, cut over at a quiet time, and check right after.
- **DNS:** the Vercel deployment is paused; there is no older host to point back at.

### Parked and decisions move to their own collections (21 Nov, plan note 4a1ccbf69d)

The code moves each project lazily on first touch, so the deploy is safe on its own; the script makes the move complete and checked. All in one sitting, on the box, with the app's environment (the lead runs it; the Orders hook asks Om first):

0. **Before deploying**: run the script's dry run from a checkout of the new commit, with the app's environment (`MONGODB_URI`, `--db <db>`), and fix every `PROBLEM:` it prints (a repeated or missing id in a Parked or decisions list). Such a project still reads from its arrays after the deploy, but a save of it is refused until it is fixed.
1. **Backup**, right before deploying: the on-box tool, which dumps Atlas (a bare `mongodump` on the box has no connection string and reaches the docker MongoDB on 27017, which Work OS never uses): `sudo systemctl start work-os-backup-local.service`, then `sudo ls -l /var/backups/work-os` must show a new `workos-nightly-<time>.archive.gz`. It holds `states`, `stateParked` and `stateDecisions` (the last two are empty or missing before the move). Section 11 keeps the newest 7.
2. **Deploy**: push master, wait until its build exists (the Actions build or the `manual-builds` release), then `sudo work-os-update`, all in the same sitting.
3. **Move**: `node --experimental-strip-types --no-warnings scripts/migrate-state-lists.mjs --db <db>` (dry run: counts per project, and any `PROBLEM:` for a repeated or missing id, which must be fixed first), then the same with `--apply`, then a dry run that must say `0 project(s) to move`. Spot-check two projects with `get_state` and `list_decisions`. The script prints counts, never text.
4. **Rollback**: redeploy the old build first (the old code reads the arrays), then run `--rollback` at once. It walks every State and gives each `parked` and `decisions` arrays (empty if need be), unsets the counts and deletes the rows, one transaction per project. Restore from the backup only if its output shows a failure, with the recipe of the device-names step 0 below (`--nsInclude '<db>.states'`, and the same for `stateParked` and `stateDecisions`). A backup taken before the move has no `stateParked` or `stateDecisions` collection: drop those if the move created them, with the app's own URI (a bare `mongosh` reaches the docker MongoDB on localhost): `sudo bash -c '. /usr/local/sbin/work-os-env.sh; load_env /etc/work-os/env; mongosh --nodb --quiet --eval "const d=connect(process.env.MONGODB_URI).getSiblingDB(process.env.MONGODB_DB); d.stateParked.drop(); d.stateDecisions.drop()"'` (the URI stays in the environment, never on a command line).

### Live or not per project (15 Dec 2026, plan `docs/plans/production-per-project.md`, part 1)

Each project now says whether its production is live. The new code reads a project with no `live` as before (a stored `production.off` means not live, else unset with today's lists), so the deploy is safe on its own; `scripts/migrate-production-live.mjs` records every project that existed before the deploy. The script writes no list: it sets `live` (`'yes'`, or `'no'` where `production.off` was stored), `productionVia: 'migration'` and `productionAt`, and unsets `production.off`. No guard changes. All in one sitting, on the box, with the app's environment (the lead runs it; the Orders hook asks Om first):

1. **Backup**, right before deploying: `sudo systemctl start work-os-backup-local.service`, then `sudo ls -l /var/backups/work-os` must show a new archive (it holds `projects`).
2. **Deploy**, then note the time of the deploy (`journalctl -u work-os-update`, or the output of a deploy by hand). A time a little before it is safe.
3. **Dry run**: `node scripts/migrate-production-live.mjs --db <db> --before <deploy time>` prints counts, never names: projects to record as live and as not live, the newer projects left unset (made at or after the deploy; guarded as before, and asked in part 2), the projects with no `createdAt` (left unset too) and the projects whose remotes follow the code list. Run it the same morning as the deploy.
4. **Apply**: the same with `--apply --before <deploy time>` (`--apply` refuses to run without `--before`). A second run changes nothing. Then the dry run again: it must say `0 project(s) to record`.
5. **Check** (read-only, with the backup's read-only user): the groups of `live` and `productionVia` in `projects` are `yes/migration` and `no/migration` (plus later `app`, and unset projects made after the deploy); no project made before the deploy lacks `live`; the number of `no/migration` equals the dry run's "as not live" count; and a project's page (Info › Code › Production) reads its old summary and "Live, kept from before (recorded <date>)".
6. **Rollback**, only with Om's yes (a person's act), and **before** the previous build is deployed again: `--rollback` sets `production.off` on every `live: 'no'` project (writing empty lists where nothing is stored) and unsets `live`, `productionVia`, `productionAt` and `productionQuote` everywhere; `production` keeps its lists and `remotesFromCode`, and `productionBy` stays. Then at once `sudo work-os-deploy --rollback` and a revert of the merge on master (else the 03:00 timer deploys the new code again; the new code reads the rolled-back data as the old code will, through `off`). Run before, the only window is the new code on rolled-back data; run after, it would undo a person's choice. As soon as the old build passes its health check, run `--rollback` again: it changes only the documents the new code wrote in between (a `live: 'no'` kept without `off`, which the old code would guard with its stored lists, and a `live: 'yes'`). The dry run's "remotes follow the code list" count is the one gap: under the old code those projects' remotes stay as stored (kept current up to the rollback), and a code remote added during the rollback joins the guard only after the roll-forward.
7. **Roll-forward**: revert the revert on master (a plain merge of dev does not bring a reverted merge back), deploy, then `--apply --before <time of that deploy>`: it records each project as the old code left it, `off` as not live and anything else as live.

### Old rows get their computer's Work OS name (Groundwork S6, plan `docs/plans/groundwork.md`)

Before the hook facts (S4) a session row, a State "where" key, a quiet folder and a code location named a computer by its hostname; now a computer has one Work OS name, and the live writers (the start and state routes) key Where by the device name the token proves, never by a hostname. `scripts/backfill-device-names.mjs` moves the old facts to the device's name. Run it on the box with the app's environment, after S4, S5 and this change are deployed (the lead runs it; the real run only with Om's yes). **Run it when no slot is held**: a slot is keyed by the machine a row names, and the run changes that name on old rows (check on the Sessions page or with `slot` that nobody holds one; a live write to a State or device between the script's read and its update is never overwritten, but a held slot is not protected).

0. **Backup and rollback**, right before the real run. Backup: the on-box tool, which dumps Atlas with the URI in `/etc/work-os/backup-env`: `sudo systemctl start work-os-backup-local.service`, then `sudo ls -l /var/backups/work-os` must show a **new** `<db>-nightly-<time>.archive.gz` (the whole database, so it holds `devices`, `presence`, `states`, `settings` and `projects`, the collections the script writes; `agentIdentities` is only read). If R2 is set up and its last upload is under 26 hours old, that unit exits without dumping (section 11), and no new archive appears: then force a local dump. First check `sudo grep -c BACKUP_NIGHTLY_FORCE /etc/work-os/backup-env` prints 0 (the switch is not already set there), then on one line, so the unset always runs: `sudo systemctl set-environment BACKUP_NIGHTLY_FORCE=1 && sudo systemctl start work-os-backup-local.service; sudo systemctl unset-environment BACKUP_NIGHTLY_FORCE` (`BACKUP_NIGHTLY_FORCE=1` is the switch `deploy/backup.sh` reads). The step is not done until a new archive shows. Never a bare `mongodump` or `mongorestore` on the box: with no connection string they reach the docker MongoDB on 27017, which Work OS never uses.
   Rollback, only if the run went wrong. `backup-env` holds the read-only backup user, so `mongorestore --drop` with it fails ("not authorized"). Use the app's own read-write URI from `/etc/work-os/env`, read by `load_env` (`deploy/env.sh`, installed as `/usr/local/sbin/work-os-env.sh`), which never runs the file through the shell: an unquoted Atlas URI holds `&`, which sh would cut, leaving the variable empty, and mongorestore would then fall back to the docker MongoDB on localhost:27017 and drop there. First, as its own step, check the archive file name and the collection with a person: `sudo ls -l /var/backups/work-os` shows the archive taken in step 0 (its exact name), and the collection to restore is one the script wrote (`presence`, `devices`, `states`, `settings` or `projects`). Stop the app (`sudo systemctl stop work-os`), then run the whole recipe as one command, so that `exit` cannot leave your shell and nothing runs with an empty URI (replace `<db>`, `<time>` and the collection first):
   ```
   sudo bash -c '
   . /usr/local/sbin/work-os-env.sh; load_env /etc/work-os/env
   case "$MONGODB_URI" in mongodb+srv://*mongodb.net*) ;; *) echo "not Atlas"; exit 1;; esac
   umask 077
   printf "uri: \"%s\"\n" "$MONGODB_URI" > /root/atlas-restore.yaml
   mongorestore --config=/root/atlas-restore.yaml --gzip --archive=/var/backups/work-os/<db>-nightly-<time>.archive.gz --nsInclude "<db>.presence" --drop
   rm -f /root/atlas-restore.yaml'
   ```
   Restore only the collections you must, one `--nsInclude` run each (no `--db` with `--nsInclude`; `--drop` replaces the collection with the dump, so anything written since is lost). The URI never goes on a command line. **This is a deliberate exception to the rule that a restore never goes over Atlas** (section 11): it is allowed only here, only for the collections the script wrote, with the app stopped, and the lead decides it. Then start the app (`sudo systemctl start work-os`).
1. **Dry run** (the default, changes nothing): `node --experimental-strip-types --no-warnings scripts/backfill-device-names.mjs --db <db> [--org <orgId>]` (Node 22.18 or newer needs no flag). `--db` and `--org` are checked: letters, digits, dash and underscore, at most 64; an empty, missing or malformed one is refused with exit code 2. It prints, per organization, counts only: records with a host, hosts added to devices, presence rows mapped, unmapped and already named, where keys, quiet folders and code locations moved, already named, ambiguous or unmapped (left), and `ambiguous hosts`: how many hostnames match several of one person's devices. Those are left and never guessed: name the device for them (a slot or a start by the Work OS name) and run again.
2. **Real run**, once the counts look right: the same with `--apply`. Every write names the old value it read, so a document someone wrote meanwhile is skipped and counted (`changed meanwhile`); run it again and the next run takes it. A second run finds nothing to do.

Rules: the mapping comes only from the session records (`agentIdentities`: device id plus host), hosts lowercased; each record's host joins its device's `hosts` (at most 10); that record's presence rows whose machine equals the host get the device id and `machineName`, other rows are left. A where key, quiet folder or code location moves to the device name only when the host maps to exactly one of that person's devices; a host two of their devices have is left. Two old where keys for one device, and one already under the name, merge to the newest `at` (none is lost to another). A device whose name cleans to nothing is never written. Code locations are folded by the key `cleanCodeLocations` uses. Slots are not rewritten. The rules are `lib/data/machine-match.ts` (pure, no imports; the script imports it). Tests: `tests/e2e/backfill.mjs`, `tests/machine-match.test.mjs`.

## 9. Environment

Names only; values live in `/etc/work-os/env` (root:workos, 0640) and nowhere else. Found with a grep of
`process.env` over `app`, `lib`, `proxy.ts`, `next.config.ts`, `scripts`, `worker`. **Secret** = never in the repo,
chat or tickets.

| Variable | For | Secret |
|---|---|---|
| `MONGODB_URI` | Atlas connection string (the app also accepts `MONGO_*_URI` names) | **yes** |
| `MONGODB_DB` | database name, `workos` | |
| `BETTER_AUTH_SECRET` | signs session cookies and MCP confirm tokens, hashes tokens, encrypts authenticator secrets. Make it once and keep it: changing it signs everyone out and breaks authenticator apps | **yes** |
| `APP_URL` | `https://work.delpat.in`: Better Auth's base URL, the passkey domain (passkeys work only on the domain they were made on), links in mail, Discord and to Claude | |
| `DEFAULT_QUIET_HOURS` | Quiet hours for people who have not set their own: `23-8` (the default), another `H-H`, or `none` | |
| `TRUST_PROXY` | `1`: trust Caddy's (or nginx's) `X-Real-IP` / `X-Forwarded-For` for per-IP sign-in limits | |
| `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` | encrypts server actions' bound arguments; Next reads it at runtime, before the (public) key in a published build. 32 random bytes, base64, made once (section 7 "The build's secrets") | **yes** |
| `OPERATOR_EMAILS` | who runs the deployment (comma list): health, Usage, Discord registration and servers. Unset = nobody | |
| `INVITE_LINK_TO_INVITER` | unset/`1`: the inviter also sees invitation links; `0`: by email only | |
| `CRON_SECRET` | the alert check's header (`work-os-alerts.timer`); 16+ characters | **yes** |
| `IG_ACCOUNT_ID`, `IG_GRAPH_VERSION` | Instagram reels (section 9a): the account id; Graph version (default `v23.0`) | |
| `IG_PAGE_TOKEN` | Instagram reels: the Page access token, sent only in an Authorization header | **yes** |
| `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_SECURE`, `EMAIL_USER`, `EMAIL_FROM`, `EMAIL_FROM_NAME` | SMTP for password reset, invitations, test mail. Without mail nobody can set a password | |
| `EMAIL_PASSWORD` | SMTP password | **yes** |
| `VAPID_PUBLIC_KEY`, `VAPID_SUBJECT` | phone push | |
| `VAPID_PRIVATE_KEY` | phone push | **yes** |
| `DISCORD_APPLICATION_ID`, `DISCORD_PUBLIC_KEY` | the Discord bot | |
| `DISCORD_BOT_TOKEN` | the Discord bot (also read by the live listener) | **yes** |
| `DISCORD_CLIENT_SECRET` | Connect Discord (OAuth, scope `identify`): Developer Portal → OAuth2 → Client Secret. Add `https://work.delpat.in/api/discord/connect/callback` as a redirect there | **yes** |
| `DISCORD_BLOCKED_CHANNELS` | extra channels never read (normally set in Settings) | |
| `DELPAT_OS_CLIENT_ID` | Work OS's client id at Delpat OS (`cli_4hbK4PhW1d2a7AYMtMXV3Q`; not secret). With the secret it switches on Settings › Connections › Delpat OS and New project › From Delpat OS; unset = hidden | |
| `DELPAT_OS_CLIENT_SECRET` | the client secret, shown once in the Delpat OS UI. Put it in this file only | **yes** |
| `DELPAT_OS_ISSUER` | default `https://os.delpat.in`; https only (http for localhost in tests) | |
| `DELPAT_OS_TOKEN_KEY` | optional: seals people's stored Delpat OS tokens (AES-256-GCM). Unset = derived from `BETTER_AUTH_SECRET`. Changing it (or that secret) makes everyone link Delpat OS again | **yes** |
| `MAILLOOM_AGENT_URL`, `MAILLOOM_WEB_URL` | the mail tools: Mailloom's agent API (`https://mail.delpat.in/mail/api/agent/v1`) and where browsers open Mailloom (`https://mail.delpat.in/mail`; the link back on a mail task, Connect's `/oauth/authorize`, and the `iss` Mailloom sends back, compared exactly). Unset agent URL = mail tools and Settings › Connections › Mail are off. Connect needs the web URL set explicitly (without it the link back falls back to the agent's host) | |
| `MAIL_KEY_SECRET` | recommended in production: seals each person's linked Mailloom key (AES-256-GCM). Unset = derived from `BETTER_AUTH_SECRET`, and then rotating that secret breaks every linked mailbox. Changing this one does the same: everyone connects (or pastes their key) again | **yes** |
| `MAILLOOM_CLIENT_ID` | Work OS's client id at Mailloom (Mailloom's `AGENT_CLIENT_ID`, e.g. `work-os`; not secret). With `MAILLOOM_AGENT_URL`, an explicit `MAILLOOM_WEB_URL` and the secret it switches on the **Connect Mailloom** button; unset = only the paste box. One Mailloom key per person across organizations: connecting in one replaces (and, if Work OS minted it, revokes) the key from another. Only keys Work OS minted are revoked (Disconnect, replace, member removal); a pasted key is just forgotten. Mailloom's `AGENT_CLIENT_REDIRECT_URIS` must hold `<APP_URL>/api/mail/callback` exactly | |
| `MAILLOOM_CLIENT_SECRET` | the shared client secret, 32+ random characters, the same value as Mailloom's `AGENT_CLIENT_SECRET`. Sent only server to server on the code-for-key swap | **yes** |
| `MAILLOOM_INTAKE_TOKEN` | the intake's shared token (Mailloom's "Report a problem" form, `POST /api/intake/mailloom`; docs/HANDOVER.md "Intake"), 32+ random characters, the same value Mailloom sends as `Authorization: Bearer`. It can only file report tasks in the one project below and post notices to the one channel below. Its own value: never reuse another secret (the same value as `MAILLOOM_CLIENT_SECRET`, `CRON_SECRET`, `BETTER_AUTH_SECRET` or `MAIL_KEY_SECRET` is refused). Unset (or shorter than 32) = both answer 503; the report links use `APP_URL` | **yes** |
| `MAILLOOM_NOTICE_CHANNEL` | the Discord channel id (digits) Mailloom's notices go to (`POST /api/intake/mailloom/notice`, the same token), posted by the Work OS bot, which needs View Channel and Send Messages there. Unset, or the bot not configured = notices answer 503 | |
| `MAILLOOM_INTAKE_PROJECT` | the `_id` of the project report tasks go to; its organization and owner come from the project (the owner gets each task, assigned). Missing or archived project = 503 | |
| `APP_TZ` | timezone for people who have not chosen one | |
| `WORK_OS_PORT` | the app's port on 127.0.0.1 (default 3100; set it only if another app has 3100, and the Caddy site's ports to match). Leave the line out for 3100: an empty value overrides the unit's default | |
| `MCP_ALLOW_URL_TOKEN` | `1` allows `/api/mcp/<key>`; leave unset | |
| `USAGE_LOG` | `off` stops the request log (Settings › Usage); leave unset | |
| `MONGODB_URI`, `MONGODB_DB`, `BACKUP_S3_URI`, `BACKUP_S3_ENDPOINT`, `BACKUP_AGE_RECIPIENT`, `BACKUP_KEEP_LOCAL`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | **not in this file**: `/etc/work-os/backup-env` (`deploy/backup-env.template`), loaded by `work-os-backup` only (section 11) | the keys and URI |
| `OWNER_EMAIL`, `OWNER_NAME` | cut-over only: the first user (Om) | |
| `DISCORD_GUILD_ID`, `DISCORD_OWNER_ID` | cut-over only: read once by `migrate-phase3`, then removed (step 6) | |

Set by the unit, not the file: `NODE_ENV=production`, `NODE_OPTIONS`, `NEXT_TELEMETRY_DISABLED`.
Not set on the server:
- old names, now unused: `APP_PASSWORD`, `MCP_TOKEN`, `SESSION_SECRET` (read only if `BETTER_AUTH_SECRET` is missing),
  `NEXT_PUBLIC_APP_TZ`;
- `BETTER_AUTH_URL`: a fallback for `APP_URL`;
- `BLOB_READ_WRITE_TOKEN`: Vercel Blob, for note files, which are switched off;
- Vercel's own: `VERCEL_ENV`, `VERCEL_REGION`, `VERCEL_GIT_COMMIT_SHA`, `VERCEL_PROJECT_PRODUCTION_URL`;
- tests only: `AUTH_RATE_LIMIT`, `MAIL_CAPTURE_DIR`, `DISCORD_API_BASE` (the Delpat OS suite points `DELPAT_OS_ISSUER` at a stub);
- build only: `NEXT_BUILD_CPUS`;
- the worker on each PC: `WORK_OS_WORKER_DIR`, `WORK_OS_CLAUDE_JSON`, `WORK_OS_CLAUDE_PROJECTS`, `DEVICE_KEY`.

### 9a. Instagram reels

`POST /api/cron/reel` publishes a prepared Instagram reel (a media container made earlier) at its slot, then alerts the owner(s): "Reel <post> is live" with the link, or "Reel <post> was NOT posted: <reason>. Post it from your phone." Alerts go to the inbox, phone push and Discord DM, ignoring quiet hours. Code: `lib/instagram.ts`.

- Caller: a one-shot systemd timer per post, with `Authorization: Bearer $CRON_SECRET` (the header only) and body `{"post":"<id>","container":"<digits>","slot":<epoch seconds>}`. The call waits for the whole run (up to about 8 minutes).
- It does not publish more than 30 minutes after the slot; it waits up to 5 minutes for a processing video; it retries a network error or 5xx twice, 20 s apart; a 4xx from Instagram is not retried.
- Env in `/etc/work-os/env`: `IG_ACCOUNT_ID`, `IG_PAGE_TOKEN` (secret), optional `IG_GRAPH_VERSION` (default `v23.0`). The token is sent only in an Authorization header and never appears in a URL, log, alert or response.
- Tests only: `IG_GRAPH_BASE` (mock Graph server) and `IG_DELAY_SCALE`; in production they are ignored unless `IG_E2E=1`, which only the e2e runner sets. If the owner cannot be told (no owner, every channel failed) it is logged and the response has `alertError`.

**Scheduling** (`deploy/reel-at.sh`, `deploy/reel-publish.sh`). This uses one timer per post and never polls. `sudo work-os-reel-at <post> <container> "YYYY-MM-DD HH:MM"` (IST, at least 1 minute and at most 23 hours ahead, because a container expires 24 hours after upload) writes `/etc/systemd/system/work-os-reel-<post>.{timer,service}`:
- **At the slot**, the service runs `work-os-reel-publish` as `workos`, which calls the route on localhost. A refused connection is retried for about 5 minutes in case the app is still starting.
- **After the run**, the service's `ExecStopPost` (as root) removes both files.
- **If the route could not be reached**, the app could not alert anyone either. The run is recorded in `/var/log/work-os-reel-failed.log`, and `--list` shows it.
- **Reboots**: unit files survive a reboot (`Persistent=true`), and transient `systemd-run` timers would not.
- **Secrets**: the service reads only `/etc/work-os/reel.env`, which holds `CRON_SECRET` and nothing else.

```bash
# install (once, and again when deploy/reel-*.sh change)
sudo install -o root -g root -m 0755 /srv/work-os/repo/deploy/reel-at.sh /usr/local/sbin/work-os-reel-at
sudo install -o root -g root -m 0755 /srv/work-os/repo/deploy/reel-publish.sh /usr/local/sbin/work-os-reel-publish
sudo grep '^CRON_SECRET=' /etc/work-os/env | sudo install -o root -g workos -m 0640 /dev/stdin /etc/work-os/reel.env
# Instagram secrets, piped from the laptop's .env, never printed; then restart the app so it reads them
grep -E '^(IG_ACCOUNT_ID|IG_PAGE_TOKEN)=' .env | ssh <box> 'sudo tee -a /etc/work-os/env >/dev/null && sudo systemctl restart work-os'
# booking from the cutroom laptop: one key that can only book, list or cancel (deploy/reel-ssh.sh parses its command)
sudo install -o root -g root -m 0755 /srv/work-os/repo/deploy/reel-ssh.sh /usr/local/sbin/work-os-reel-ssh
echo 'restrict,command="/usr/local/sbin/work-os-reel-ssh" <the laptop public key>' >> ~ubuntu/.ssh/authorized_keys
#   laptop: ssh -i ~/.ssh/kkt_reel ubuntu@<box> book <post> <container> 2026-11-13 19:31 | list | cancel <post>
# use (on the box)
sudo work-os-reel-at <post> <container> "2026-11-13 19:31"     # prints work-os-reel-<post>, at most 50 scheduled
sudo work-os-reel-at --list
sudo work-os-reel-at --cancel <post>
sudo journalctl -u work-os-reel-<post>
```

## 10. Cut-over (once, with Om)

Atlas still holds single-user data from before phase 1. `work-os-cutover` (`scripts/cutover.sh`, installed root-owned
in section 4) moves it, in the order from WORK-STATE. Root only stops and starts the app and edits the env file; the
every node step runs as `workos`, from the live release (`/srv/work-os/current`, so deploy first), and the backup as
`workos-backup` (section 11: create that user first).

| Step | What | Script |
|---|---|---|
| 0 | variables present (names only printed). With `--apply`, whatever `--from` says: `mongodump` first, and the app stopped (`--service`) until step 5 or the end | `work-os-backup --local-only` |
| 1 | an account for every `OPERATOR_EMAILS` address, first: an invitation to an operator address that has no account would make whoever accepts it the operator | `scripts/create-operators.mjs` |
| 2 | Om as the first user, organization Delpat, Om owner; old computers revoked | `scripts/migrate-auth.mjs` |
| 3 | `orgId`/owner/visibility on everything: first `--copy-to <db>_cutover_<time>` (a rehearsal on a copy, run twice to prove there is nothing left), then `--apply` | `scripts/migrate-ownership.mjs` |
| 4 | schedule, modes, timezone, Discord ids as data | `scripts/migrate-phase3.mjs` |
| 5 | the app is started (Discord has no commands to register any more: a no-op kept so the step numbers stay) | |
| 6 | `DISCORD_GUILD_ID` and `DISCORD_OWNER_ID` removed from `/etc/work-os/env` (a dated copy is kept beside it; delete it once all is well) | |

It is a dry run unless `--apply`, stops at the first error, and every step is idempotent (`--from N` to resume).

```bash
sudo work-os-cutover --db workos --env-file /etc/work-os/env                           # dry run: read it
sudo work-os-cutover --db workos --env-file /etc/work-os/env --apply --service work-os  # do it
```

A dry run on a database from before step 2 can only say that steps 3 and 4 wait on it. For a full dry run, rehearse
on a restored copy (section 11): `--db workos_restore --to 4 --skip-backup`.

Then Om:
1. `https://work.delpat.in/login` → *Forgot password?* → his address → sets a password from the mail; turns the
   authenticator app and passkeys on again.
2. claude.ai: Settings → Connectors → add (or edit) the custom connector with URL `https://work.delpat.in/api/mcp` and press Connect: he signs in to Work OS and presses Allow (OAuth; no key). Claude Code: `claude mcp add --scope user --transport http work-os https://work.delpat.in/api/mcp`, then `/mcp` → Authenticate. `APP_URL` must be exactly `https://work.delpat.in` (it is the OAuth issuer and resource).
3. Claude › Setup: Claude Code keys; re-adds each computer and puts the new `wkr_` key and
   `baseUrl: https://work.delpat.in` in the worker config.
4. Discord Developer Portal: Interactions Endpoint URL → `https://work.delpat.in/api/discord/interactions` (the buttons), OAuth2 → Redirects → `https://work.delpat.in/api/discord/connect/callback`, and the Message Content intent on. `work-os-discord.service` (the live listener) runs on the box; `journalctl -u work-os-discord` shows it.
5. Only then invites the team (Settings › Members).

Later, once all is well: `migrate-auth.mjs --db workos --apply --drop-old` deletes the old auth data, and the
`workos_cutover_*` copy can be dropped in Atlas.

### Rehearsal (2026-10-22, local throwaway mongod, never Atlas)

1. **Seed.** The app at f9ae24e (the commit before phase 1) was built in a scratch folder and run against an empty
   throwaway database. `tests/rehearsal/seed-legacy.mjs` filled it through that old app's MCP and alert cron, plus
   direct inserts in the old shapes for what has no tool:
   - 4 projects, 14 tasks (dependencies, recurring, done, blocked, one given to Claude), 22 history entries;
   - 4 notes (with a sub-page), 2 Claude items (one waiting on Om), 1 trashed task;
   - 2 weekly reviews with the old fields, 2 routine logs with `bidsPlaced`;
   - an old Claude Code key, an old computer with a folder, a push device, 5 inbox notices and 4 alert-log entries;
   - the old settings documents (`notify`, `dispatcher`, `discord`, `security`).
2. **Cut-over.** `scripts/cutover.sh`, first as a dry run, then `--apply --skip-backup --to 4`. Then the new app was
   started (a build made with no variables set), with a stand-in for Discord (`tests/rehearsal/discord-stub.mjs`),
   and `--apply --from 5`. Steps 0–4 took about 5 s on this data. Results:
   - Step 1 made both operator accounts, and step 2 found Om's.
   - Step 3: the copy migrated, and a second run on it found nothing left. The only thing reported was the old
     computer's folder, which stays without an owner by design.
   - Step 5 registered `link, task, today, done, progress, Add to Work OS`, and the temporary key was gone afterwards.
   - Step 6 removed the two variables.
3. **The app afterwards** (`tests/rehearsal/check-cutover.mjs`): **25/25 checks passed.**
   - Sign-in: the reset mail reached Om; he set a password and signed in.
   - Pages: Tasks, Today, Projects, Notes, Review › Done and Trash showed the old items, and Timetable showed his old
     week.
   - `/api/admin/health` answered him with counts matching the database, and 401 without a session. MCP
     `list_tasks` with his key listed the old tasks.
   - Database: every document has an organization (except the old computer's folder); the old settings ids are gone;
     the old computer is revoked; reviews hold `answers`; routine logs hold `count`.
   - Records: the task given to Claude records Om, and the Claude item waits on Om.
4. **Again.** The whole chain run a second time with `--apply` changed nothing. A missing `OPERATOR_EMAILS`
   stopped it at step 0, and a malformed one at step 1.

To repeat it: seed as above (old app on a throwaway database), then
`OLD_BASE=… MCP_TOKEN=… CRON_SECRET=… MONGODB_URI=… MONGODB_DB=… node tests/rehearsal/seed-legacy.mjs`,
`scripts/cutover.sh` with a scratch env file, and
`BASE=… MAIL_CAPTURE_DIR=… OWNER_EMAIL=… BETTER_AUTH_SECRET=… MONGODB_URI=… MONGODB_DB=… node tests/rehearsal/check-cutover.mjs`.
The app under test needs `MAIL_CAPTURE_DIR` set, so the reset mail lands in a folder.

**After the cut-over**, once Om has signed in and checked his data: `sudo work-os-cleanup-cutover` lists what the
move left behind (env backups, plaintext dumps, build tarballs in /tmp, the `_cutover_` rehearsal databases and the old
`workos` database when the app uses another); `--apply` deletes it. It never drops `MONGODB_DB` and touches no other
cluster. The temporary Atlas user for the copy is deleted by hand.

## 11. Backups

Atlas M0 (free) has no snapshots and no point-in-time restore: **this dump is the only backup.** `work-os-backup.timer`
runs `work-os-backup` (`deploy/backup.sh`) nightly at 03:30 IST (22:00 UTC, up to 15 min random delay, `Persistent`),
as its own system user **`workos-backup`** (not `workos`: the app could otherwise read the backup's environment, the R2
keys that can delete backups included, through `/proc`), at idle CPU and I/O priority with `MemoryMax=256M`,
`ProtectProc=invisible` and no capabilities. It loads **only `/etc/work-os/backup-env`**, never the app's env file.

1. checks everything first (R2 settings, the age key, the tools) and that `/var/backups/work-os` (fixed; 0700,
   owned by `workos-backup`) has 1 GB free (`BACKUP_MIN_FREE_KB`); a missing recipient or keys stops the run before
   any dump (fail closed: no unencrypted upload, ever). It warns if a plaintext `*.archive.gz` older than 3 days is
   still there (a forgotten cut-over dump);
2. `mongodump --archive --gzip | age -r <public key>` into one file `workos-<UTC time>.archive.gz.age` (a few MB; the
   connection string goes to mongodump in a 0600 temp file, never on a command line, and mongodump never sees the R2
   keys). An encrypted file under 2 KB is refused as broken;
3. `aws s3 cp` to `BACKUP_S3_URI` through `BACKUP_S3_ENDPOINT` (R2: region `auto`, no `--sse` header, R2 encrypts at
   rest), then `aws s3 ls` of that object and a size comparison; any mismatch exits non-zero;
4. deletes the local file (`BACKUP_KEEP_LOCAL=0`; a failed upload also leaves nothing behind, tomorrow dumps again).
   With `BACKUP_KEEP_LOCAL=N` it keeps the newest N. Without `BACKUP_S3_ENDPOINT` it targets real S3 (instance role,
   `--sse AES256`); that mode still needs `/etc/work-os/backup-env` to exist (the unit loads it; leave the AWS key
   lines out).

Any failure exits non-zero, so systemd marks the unit failed: `systemctl --failed`, `journalctl -u work-os-backup`.
The service prints names and sizes only, never a URI or key. Nothing raises an alert on a failed backup yet: check
`systemctl status work-os-backup` now and then, and after a deploy.

**On-box nightly copy (until R2 is set up).** `work-os-backup-local.timer` (02:30 IST = 21:00 UTC, up to 10 min random delay) runs `work-os-backup --nightly-local`: the same `mongodump` of Atlas, as a plain gzip archive `/var/backups/work-os/workos-nightly-<UTC time>.archive.gz` (0600, folder 0700, owned by `workos-backup`; no age, no aws), keeping the newest 7 (`BACKUP_NIGHTLY_KEEP`; older ones go only after a good dump). It is **on the same disk as the app: not off-box, not encrypted, and it does not replace the R2 backup**; a lost box loses it. It needs only `MONGODB_URI` and `MONGODB_DB` in `/etc/work-os/backup-env`. If that file also holds `BACKUP_S3_URI` and `BACKUP_AGE_RECIPIENT` (R2 set up), the local run exits without dumping **only while the R2 backup's last good upload is under 26 hours old** (the R2 run writes `/var/backups/work-os/.r2-last-ok` after its size check), so a night is not dumped twice; if R2 is configured but silent for longer, the local run warns and dumps anyway. `BACKUP_NIGHTLY_FORCE=1` keeps both.

1. On the box: `sudo cp deploy/systemd/work-os-backup-local.{service,timer} /etc/systemd/system/` (and, if `work-os-backup` is not yet in `/usr/local/sbin`, `sudo install -m 0755 deploy/backup.sh /usr/local/sbin/work-os-backup`, as in section 4), then `sudo systemctl daemon-reload && sudo systemctl enable --now work-os-backup-local.timer`.
2. One hand run: `sudo systemctl start work-os-backup-local.service && journalctl -u work-os-backup-local -n 20`, then `sudo ls -l /var/backups/work-os`.
3. Restore into a throwaway mongod (never over Atlas): `mongod --dbpath /tmp/restore-db --port 28030 --fork --logpath /tmp/restore.log`, then `sudo cat /var/backups/work-os/workos-nightly-<time>.archive.gz | mongorestore --uri mongodb://127.0.0.1:28030 --gzip --archive`, and look at it with `mongosh --port 28030 workos`. Stop that mongod and delete `/tmp/restore-db` afterwards.

Tested with a stubbed `mongodump` only (`bash tests/backup-local.sh`: name, rotation to exactly 7, failed dump, R2 skip); a real dump against Atlas has not been run.

**Setup (once).** Om does the first three steps; none of the values goes in the repo.

1. **age key pair, on Om's PC** (not on the server): `age-keygen -o work-os-backup.key`. It prints the public key
   (`age1...`). Keep the file in a password manager or offline; without it no backup can be read, and anyone with it
   can read all of them. Only the public key goes on the box.
2. **R2 bucket** (Cloudflare dashboard, R2): a private bucket (no public access, no custom domain), with two rules
   that are **required**: a **bucket lock rule retaining every object for 7 days** (so a stolen key cannot erase
   recent backups), and a **lifecycle rule deleting objects after 30 days** (prefix `work-os/`; the lock must not
   outlast it).
3. **API token** (R2, Manage API tokens, Create): permission **Object Read & Write** (R2 has no write-only
   permission, and the post-upload `ls` needs read), **scoped to that one bucket**, nothing else. Note the Access Key
   ID, Secret Access Key and the account's S3 endpoint (`https://<account id>.r2.cloudflarestorage.com`). The token
   can delete what it wrote; the age encryption (nobody can read it) and the lock (nobody can erase it within 7 days)
   are what cover that.
4. **Database user:** make a second Atlas user with `read` on `workos` only for the backup (the app's user can write).
5. **On the server:**

```bash
sudo apt-get install -y age
# MongoDB Database Tools (section 2) and the aws CLI v2 (arm64) installed
sudo adduser --system --group --no-create-home --home /nonexistent workos-backup   # nologin, no home, no linger
sudo install -d -o workos-backup -g workos-backup -m 0700 /var/backups/work-os
sudo install -o root -g workos-backup -m 0640 /srv/work-os/repo/deploy/backup-env.template /etc/work-os/backup-env
sudo nano /etc/work-os/backup-env   # the backup's Atlas URI, bucket, endpoint, age1... key, and the R2 key pair
sudo cp /srv/work-os/repo/deploy/systemd/work-os-backup.* /etc/systemd/system/ && sudo systemctl daemon-reload
sudo install -o root -g root -m 0755 /srv/work-os/repo/deploy/backup.sh /usr/local/sbin/work-os-backup
sudo systemctl start work-os-backup && journalctl -u work-os-backup -n 20   # one by hand: it should say "checked"
```

6. **Restore drill: required before the timer is enabled** (below). Only after one succeeds:
   `sudo systemctl enable --now work-os-backup.timer`.

`/etc/work-os/backup-env` holds the R2 keys and the database URI. It is `0640 root:workos-backup`, so the app user
(`workos`) cannot open it, and the backup unit never loads `/etc/work-os/env`. The R2 keys live only there.

**Before the cut-over** (`scripts/cutover.sh` step 0) runs `work-os-backup --local-only` **as `workos-backup`**
(`--backup-user`; the script needs that user to exist): a plain gzip dump in `/var/backups/work-os`, which `workos`
cannot read (0700). It needs the same 1 GB free, no R2 or age, and the database URI the cut-over loaded from its
`--env-file`. It is **not encrypted** and never deleted by the script, and it is the safety copy for the move on M0.
Once the cut-over is checked and the first nightly upload has succeeded, delete it:
`sudo find /var/backups/work-os -maxdepth 1 -name '*.archive.gz' -delete` (the `.age` files are the nightly ones).
A nightly run warns in the journal while one older than 3 days remains.

**Restore drill** (once after setup, before enabling the timer, then every few months; this is also how the move is
rehearsed). It needs the age private key from Om's PC. Do it on Om's PC (or another trusted machine with `age`, `aws`
and the Database Tools), not on the server, so the private key never touches it. On Windows the commands need Git Bash
or WSL.

**The scratch database must be a throwaway local `mongod`** (for example one started on a spare port with an empty
`--dbpath`), **never the live cluster**: `$SCRATCH_MONGODB_URI` is that local server. Restoring into Atlas risks
the live database, and a typo in the namespace flags can overwrite it.

```bash
# 1. Download (the bucket's keys, this session only; a leading space keeps a line out of history) and decrypt.
 export AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... AWS_DEFAULT_REGION=auto
 EP=https://<account id>.r2.cloudflarestorage.com
aws --endpoint-url $EP s3 ls s3://<bucket>/work-os/
aws --endpoint-url $EP s3 cp s3://<bucket>/work-os/workos-<time>.archive.gz.age .
age -d -i work-os-backup.key -o drill.archive.gz workos-<time>.archive.gz.age

# 2. Restore into the scratch server, renaming the namespace. The connection string goes in a 0600 config file.
DB=workos
umask 077; printf 'uri: "%s"\n' "$SCRATCH_MONGODB_URI" > drill.yaml     # mongodb://127.0.0.1:<port>
mongorestore --config=drill.yaml --archive=drill.archive.gz --gzip \
  --nsInclude "$DB.*" --nsFrom "$DB.*" --nsTo "${DB}_restore.*"

# 3. Check: the same collections and counts as the live database (mongosh on the scratch server:
#    db.getSiblingDB("workos_restore").tasks.countDocuments(), against the same count on workos). Then stop the
#    scratch mongod and delete drill.*, the .age file and its dbpath, and unset the keys.
```

A real restore is the same without `--nsFrom`/`--nsTo` and with the app stopped first (into `workos`, `--drop` only
when replacing what is there). The same steps rehearse the cut-over on the restored copy
(`scripts/cutover.sh --db workos_restore --to 4 --skip-backup`, with the app's `MONGODB_URI` pointed at the scratch
server).

The dumps hold password hashes, encrypted authenticator secrets and everyone's tasks. They leave the box only
encrypted; keep the private key apart from the bucket's credentials.

## 12. Push

Pages and workers hold one long-lived HTTP response each: Server-Sent Events, not WebSockets (docs/ops/multi-user.md
"As built: phase 5 push"). So there is **no custom server and no `Upgrade` to forward** (the site's upgrade map is not needed for push): `next start` serves the two
streams from ordinary route handlers.

| Stream | Path | Who |
|---|---|---|
| Pages | `GET /api/stream` | session cookie (the proxy checks it like any page) |
| Workers | `GET /api/worker/stream` | `Authorization: Bearer wkr_…` |

**With Caddy** (the box's server, `deploy/caddy/work-os.caddy`) this is all in the site: `flush_interval -1`
(every event goes out at once), no `encode` (no compression by Caddy), no read timeout on the upstream by default
(the streams last 30 minutes), HTTP/1.1 keep-alive to the app, HTTP/2 to browsers by default, and no connection
limit to raise. What Caddy does not have is nginx's per-address limit on streams (below): the app's own caps (10 per
person, 2 per computer) are what limits them. Tested with Caddy 2.11.7 ("Tested so far").

**With nginx** (the alternative), what it must do for those two paths:

- **No buffering.** The responses send `X-Accel-Buffering: no`, which nginx honours by itself; setting
  `proxy_buffering off;` on the two locations as well does no harm. Without it, events sit in nginx's buffer and
  arrive minutes late.
- **Long read timeout.** A stream stays open up to 30 minutes; the server sends a comment line every 25 s.
  `proxy_read_timeout` must be above 25 s (nginx default 60 s is enough; 120 s gives room). `proxy_send_timeout` the
  same.
- **HTTP/1.1 to the app, keep-alive.** `proxy_http_version 1.1;` and `proxy_set_header Connection "";` (no
  `Connection: close` to the upstream).
- **No gzip of the stream in nginx.** `text/event-stream` should not be in `gzip_types` (Next compresses and flushes
  per event itself).
- **HTTP/2 to browsers** (`listen 443 ssl http2;` or `http2 on;`). Over HTTP/1.1 a browser allows about 6 connections
  per site, and every open Work OS tab holds one stream (a tab out of view drops it after a minute). With HTTP/2 they
  share one connection.
- **One app instance** (deploy/systemd/work-os.service runs one `next start`; no cluster mode). The hub that routes hints to streams lives in the
  process; a second instance would not hear the first one's writes (and the in-memory role, member and rate caches
  have the same limit).
- Forward the usual `Host`, `X-Forwarded-For`, `X-Forwarded-Proto` as for every route.

- **Connection limits.** Every open stream holds two connections in nginx (browser and app) for up to 30 minutes.
  Debian's default `worker_connections 768` runs out at a few hundred streams. Set it explicitly in
  `/etc/nginx/nginx.conf` and raise nginx's file limit to match:

  ```nginx
  worker_rlimit_nofile 16384;          # top level
  events { worker_connections 4096; }  # per worker process
  ```

  ```bash
  sudo systemctl edit nginx            # add the two lines below, save
  #   [Service]
  #   LimitNOFILE=16384
  sudo nginx -t && sudo systemctl restart nginx
  ```

  The app's unit (`deploy/systemd/work-os.service`) already sets `LimitNOFILE=16384`.
- **Per-address limits.** The stream block allows 20 open streams per address (`limit_conn`) and 30 new ones a
  minute with a burst of 20 (`limit_req`); past that nginx answers 429 and the client retries with backoff. Raise
  the 20 if a whole office reaches the site from one address. The app caps them as well: 10 page streams per person
  and 2 worker streams per computer; a new one past that closes the oldest (`bye` `limit`). A tab whose stream was
  closed that way falls back to its slow poll until it comes back into view.

The block is in `deploy/nginx/work-os.conf` (`location ~ ^/api/(stream|worker/stream)$`). The site's `location /`
already has buffering off and a 300 s timeout, so the streams would work without it; the block makes it explicit and
turns gzip off. `/api/live` stays the plain liveness route (no session, outside the proxy). The streams are not
under it: they go through the proxy's session check like every other API route, and each route checks the session
or device key again itself.

Check after the deploy: `curl -N -H "Authorization: Bearer <wkr_ key>" https://work.delpat.in/api/worker/stream`
prints `event: hello` at once and `: ping` every 25 s. `/api/admin/health` (operator) shows `push: { pages, workers }`,
the streams open now.

Restarting the app drops every stream; pages and workers reconnect within seconds (backoff starts at 1 s), and a page
refreshes once after the gap.

