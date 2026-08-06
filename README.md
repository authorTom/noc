# NOC

A network operations centre for your home lab. Watches your Docker containers,
the machines they run on, and the services you actually care about — and tells
you on Discord or Telegram when something breaks.

- **Docker container monitoring** across multiple hosts — state, health, CPU,
  memory, network, restart counts, logs, and start/stop/restart controls
- **Host metrics** — CPU, memory, load, per-filesystem disk usage, network and
  disk throughput, temperature, uptime
- **Uptime checks** — HTTP and TCP probes with response-time history and
  rolling 24h/7d uptime
- **Alerting** — thresholds with a hold-time so brief spikes don't page you,
  plus acknowledge, silence, and quiet hours
- **Everything configurable in the browser** — add Docker hosts, checks,
  notification channels and alert rules from the Settings page; changes apply
  immediately, with no container restart
- **Live UI** — one WebSocket feeds every page; clean, responsive, light/dark

Single container, no external database, no agent to install on the machine
running it.

---

## Quick start

```bash
git clone https://github.com/authorTom/noc.git
cd noc
cp .env.example .env
cp config/noc.example.yml config/noc.yml
```

Generate a password hash and paste it into `.env` as `NOC_PASSWORD_HASH`:

```bash
docker run --rm ghcr.io/authorTom/noc:latest \
  node server/dist/index.js hash-password 'your-password'
```

Generate a session secret for `NOC_JWT_SECRET`:

```bash
openssl rand -hex 32
```

Edit `config/noc.yml` to point at your first Docker host, then:

```bash
docker compose up -d
```

The dashboard is on <http://localhost:8080>. Everything else — extra hosts,
uptime checks, Discord and Telegram channels, alert thresholds — can be added
from **Settings** in the browser.

> Wrap the hash in single quotes in `.env`. bcrypt hashes contain `$`, which
> Docker Compose would otherwise try to expand.

---

## Where configuration lives

`config/noc.yml` **seeds NOC's database on first run**. After that the database
is the source of truth and the file is no longer read.

This is what makes the Settings page work without the two failure modes a
hybrid would have: no "I edited the file and nothing happened", and no "the
file overwrote what I set in the UI".

| | |
|---|---|
| **Settings → Export** | Writes a fresh `noc.yml` from the live config, secrets replaced by `${ENV_VAR}` references so it is safe to commit |
| **Settings → Reload from file** | Re-seeds every section from `noc.yml`, discarding UI changes |
| **Always from the environment** | The listen port and the login credentials — the port is bound at startup, and the credentials gate access to the Settings page itself |

Secrets you enter in the dashboard (webhook URLs, bot tokens, exporter
passwords, check headers) are encrypted with AES-256-GCM before being written,
and are never sent back to the browser — the fields show a mask you can submit
unchanged. Set `NOC_SECRET_KEY` to keep the key out of the data volume; leave
it blank and NOC generates one and stores it alongside the data.

Changes take effect immediately. Editing a Docker host restarts the collector
for that host, editing a check reschedules it, and editing a channel rebuilds
the notifier — all in place, without dropping your session or the WebSocket.

---

## How it talks to Docker

`docker-compose.yml` puts a **socket proxy** between NOC and the Docker socket,
allowlisting only the endpoints NOC uses. This matters: `/var/run/docker.sock`
is root-equivalent on the host, and mounting it `:ro` does not change that —
read-only refers to the socket file, not to what you can ask the daemon to do.

The proxy is a real reduction in exposure but it is not a sandbox. `POST=1` is
enabled by default so the start/stop/restart buttons work, and `POST` combined
with `CONTAINERS` also permits container create and delete. If you only want
monitoring, set `POST=0` in the proxy and `NOC_READ_ONLY=true` for NOC, and the
controls disappear from the UI and are rejected by the API.

To skip the proxy and mount the socket directly, see the comments at the bottom
of `docker-compose.yml`.

---

## Monitoring more than one machine

Add hosts under **Settings → Docker hosts**, which includes a *Test connection*
button that dials the daemon before you save. Each one needs a way to reach the
Docker API, and — separately — a way to report host metrics, because the Docker
API does not expose host CPU, RAM or disk.

| Setup | Docker API | Host metrics |
|---|---|---|
| The machine running NOC | socket proxy, or `type: socket` | `provider: procfs` via the `/host` mounts |
| Another machine on a trusted LAN | socket proxy on that machine, `type: tcp` | `provider: node-exporter` |
| Another machine across networks | `type: tcp` with mutual TLS on 2376 | `provider: node-exporter` |

For a remote machine, run one container on it:

```yaml
services:
  node-exporter:
    image: quay.io/prometheus/node-exporter:latest
    command:
      - '--path.rootfs=/host'
      - '--collector.filesystem.mount-points-exclude=^/(sys|proc|dev|host|etc)($$|/)'
    pid: host
    ports: ["9100:9100"]
    volumes: ["/:/host:ro,rslave"]
    restart: unless-stopped
```

then add the host in **Settings → Docker hosts** with connection `TCP`,
`192.168.1.20:2375`, and host metrics set to `node_exporter` pointing at
`http://192.168.1.20:9100/metrics`. The equivalent YAML, if you prefer to seed
it from the file:

```yaml
dockerHosts:
  - id: nas
    name: NAS
    type: tcp
    host: 192.168.1.20
    port: 2375
    metrics:
      provider: node-exporter
      url: http://192.168.1.20:9100/metrics
```

Exposing the Docker daemon on 2375 is **unauthenticated** — anyone who can
reach that port controls that machine. Use it only on a network you trust, and
prefer a socket proxy or [mutual TLS on 2376](https://docs.docker.com/engine/security/protect-access/).

---

## Alerting

Rules are edited under **Settings → Alert rules**. Every rule has a
**threshold** and a **must hold for** — how long the condition must stay true
before it fires. That hold time is the difference between a useful alert and a
noisy one.

| Rule type | Fires when | Threshold unit |
|---|---|---|
| `container_state` | Non-zero exit, dead, or stopped despite `restart: always` | — |
| `container_health` | Docker healthcheck reports unhealthy | — |
| `container_restarts` | Restarts within a rolling 10-minute window | count |
| `container_cpu` | CPU above threshold | % of the **whole host** |
| `container_mem` | Memory above threshold | % of the container's limit |
| `host_unreachable` | Docker daemon stops responding | — |
| `host_cpu` / `host_mem` | Host resource above threshold | % |
| `host_disk` | Any filesystem above threshold (one alert per mount) | % |
| `check_down` | An HTTP/TCP check fails `failureThreshold` times | — |
| `check_latency` | A check responds slower than the threshold | ms |

`container_cpu` is measured against the whole machine, not a single core, so
`90` means one container is consuming the entire host rather than merely
saturating one of eight cores.

Scope a rule with **hosts**, **containers**, **checks** and **never alert on** —
all accept `*` wildcards. Excluding `*transcode*`, `jellyfin` and `plex` from
the CPU rule is the usual first edit, since those are meant to peg the CPU.

**Acknowledge** an alert to stop the reminders while leaving it visible.
**Silence** a pattern to suppress notifications for a container, host, check or
rule for a set period. **Quiet hours** hold everything below a chosen severity
until morning.

### Notifications

Add channels under **Settings → Notifications**. Each has its own severity
floor, so a sensible split is Discord for warnings and Telegram for critical
only — your phone then buzzes only when it matters.

Every channel has a **Test** button. Use it before you rely on the setup.

Set `NOC_BASE_URL` or your notifications arrive without a link back to the
dashboard.

---

## Configuration reference

Full annotated reference: [`config/noc.example.yml`](config/noc.example.yml).
Environment variables always override the file.

Anything not listed below is editable in the dashboard rather than by
environment variable.

| Variable | Default | Purpose |
|---|---|---|
| `NOC_USERNAME` | `admin` | Login username |
| `NOC_PASSWORD_HASH` | — | bcrypt hash; **required** unless auth is disabled |
| `NOC_PASSWORD` | — | Plaintext, hashed at boot. Prefer the hash |
| `NOC_JWT_SECRET` | generated | Session signing key; persisted if unset |
| `NOC_SECRET_KEY` | generated | Encrypts secrets stored in the database |
| `NOC_AUTH_ENABLED` | `true` | Set `false` only behind an SSO proxy |
| `NOC_READ_ONLY` | `false` | Disables all container controls |
| `NOC_BASE_URL` | seed | Public URL for notification links; editable in Settings after first run |
| `NOC_PORT` | `8080` | Listen port — environment only |
| `NOC_TRUST_PROXY` | seed | Trust `X-Forwarded-*` |
| `NOC_LOG_LEVEL` | seed | `debug`, `info`, `warn`, `error` |
| `NOC_CONFIG` | `/config/noc.yml` | Config file path |
| `NOC_DATA` | `/data/noc.db` | SQLite database path |

### Storage and retention

SQLite in the `noc-data` volume. Samples are stored at full resolution for
24 hours, then folded into 5-minute rollups kept for 30 days; events and alert
history keep 90 days. All configurable under `collection`. A 20-container host
uses roughly 50 MB.

---

## Development

Requires Node 23.4+ (NOC uses the built-in `node:sqlite`, so there is nothing
to compile).

```bash
npm install
npm run dev      # API on :8080, Vite dev server on :5173
npm run build
npm run typecheck
```

Point it at your Docker socket with a local config file:

```bash
NOC_CONFIG=./config/noc.yml NOC_DATA=./data/noc.db npm start
```

### Layout

```
server/src/
  config.ts        Zod schemas for every config section
  settings/        DB-backed config store, CRUD routes, YAML export
  runtime.ts       Restarts the affected subsystems when settings change
  db/              SQLite schema, time-series store with rollups
  docker/          Docker Engine API client, multi-host monitor
  hosts/           procfs and node_exporter metric collectors
  checks/          HTTP and TCP probe runner
  alerts/          Rule engine, Discord and Telegram notifiers
  api/             REST routes and the WebSocket feed
web/src/
  pages/           One file per view
  components/      UI kit, charts, layout
  hooks/useLive.ts Single WebSocket feeding every page
```

The Docker client is written directly against the Engine API rather than using
a library, so unix sockets and remote TLS share one code path and there is one
less transitive dependency.

---

## Security notes

- The dashboard is a **single-user** app. Anyone who logs in has full control,
  including editing which Docker hosts NOC connects to.
- Do not expose it to the internet on plain HTTP. Put it behind a reverse proxy
  with TLS, or reach it over Tailscale/WireGuard.
- Login is rate-limited to 8 failed attempts per IP per 15 minutes. Set
  `NOC_TRUST_PROXY=true` behind a proxy so that limit sees real client IPs.
- The session cookie is `httpOnly` and `SameSite=Lax`, and is marked `Secure`
  automatically when served over HTTPS.
- Stored secrets are encrypted at rest, which protects backups and volume
  snapshots. It does not protect against someone who already has the running
  container — they have the key too.
- Read the socket-proxy section above before deciding how much Docker access to
  grant.

---

## License

MIT — see [LICENSE](LICENSE).
