# Installing Deep Re SearXNG

This guide installs the full stack on a Linux machine: SearXNG (metasearch,
JSON API), Valkey (cache), an Xray proxy that dials your Hysteria2
subscription and always picks the fastest healthy node, the optional IEEE
Xplore browser adapter, and the MCP server that exposes all of it to AI
assistants. Everything binds to `127.0.0.1` only — nothing is published to
your network.

## Prerequisites

- Docker Engine with Compose v2 (`docker compose version` must print v2.x)
- `git`, `curl`, and `jq` for the verification steps
- A subscription URL that returns **Hysteria2** share links
  (`hysteria2://…` or `hy2://…`), plain-text or base64-encoded. Nodes are
  matched by name with the regular expression `XRAY_NODE_REGEX`, which
  defaults to `.*-hy2$` — name the nodes you want to use with a `-hy2`
  suffix, or override the pattern.
- For the on-demand mode: a systemd user session.

Node.js and Python are only needed for development and the research-skills
workflow — see [Deep research setup](deep-research.md).

## 1. Clone the repository

```bash
git clone https://github.com/FivePebblesGPT/deep-re-searxng.git
cd deep-re-searxng
```

The bundled systemd unit expects the checkout at
`~/Repos/FivePebblesGPT/deep-re-searxng`. Clone there to skip configuration,
or plan on the path override from step 6.

## 2. Create the two private files

Both are excluded from Git and Docker builds. They stay local across
updates.

**`searxng/settings.yml`** — SearXNG configuration:

```bash
umask 077
cp searxng/settings.example.yml searxng/settings.yml
```

- Replace `server.secret_key` with the output of `openssl rand -hex 32`.
- To enable GitHub Code Search, put a personal access token in
  `ghc_auth.token` and set `inactive: false` for `github code`.
- To enable the IEEE Xplore engine (step 7), set `inactive: false` for
  `ieee xplore`.

The example file already routes every engine through the bundled Xray proxy
and sets `impersonate: chrome` for `duckduckgo web` (see
[Troubleshooting](#troubleshooting)).

**`.xray-subscription-url`** — one line, your subscription URL:

```bash
umask 077
printf '%s\n' 'https://provider.example/subscription?token=…' > .xray-subscription-url
```

The URL must use HTTPS. Links with unverified TLS (`insecure=1`) and links
with unsupported parameters are skipped. The URL is mounted into the proxy
container as a Docker secret; the generated Xray configuration lives only in
the container's temporary storage.

If your user ID is not 1000, export
`XRAY_PROXY_USER="$(id -u):$(id -g)"` for manual `docker compose` runs. The
systemd service uses your UID and GID automatically.

## 3. Build and start

```bash
docker compose -p deep-re-searxng -f compose.yaml up -d --build --wait
docker compose -p deep-re-searxng -f compose.yaml ps
```

This starts four containers: `searxng` (UI and JSON API on host port 8080),
`valkey`, `xray-proxy` (internal) and `deep-re-searxng` (the MCP server,
published on host port 3010).

## 4. Verify

```bash
curl --fail http://127.0.0.1:3010/health          # MCP server
curl --fail http://127.0.0.1:8080/healthz         # SearXNG
curl -fsS 'http://127.0.0.1:8080/search?q=searxng&format=json' | jq '.results | length'
```

The last command must return a positive number. Browse
`http://127.0.0.1:8080` for the UI. `xray-proxy` selects the fastest node
during startup, so the very first search may return empty — retry once after
a minute. A failing proxy makes the whole `up --wait` fail fast, which is
intentional: check `docker compose -p deep-re-searxng logs xray-proxy` if so.

## 5. Connect an MCP client

- While the stack runs manually: `http://127.0.0.1:3010/mcp`
- With on-demand activation (next step): `http://127.0.0.1:3000/mcp`

Any client that speaks Streamable HTTP works. For OpenCode, add to
`opencode.jsonc`:

```json
{
  "mcp": {
    "deep_re_searxng": {
      "type": "http",
      "url": "http://127.0.0.1:3000/mcp"
    }
  }
}
```

The server provides four tools: `searxng_web_search`,
`searxng_search_suggestions`, `searxng_instance_info` and `web_url_read`.
The research-skills workflow around them is described in
[Deep research setup](deep-research.md).

### OpenCode research tooling (optional)

The six research skills already live in the checkout under
`.agents/skills/`, and the bundled OpenCode definitions for the read-only
researcher agent and the workflow adapter live under `opencode/`. To make
all of them available globally:

```bash
mkdir -p ~/.agents/skills ~/.config/opencode/agents ~/.config/opencode/instructions
for skill in .agents/skills/*; do
  ln -sfn "$PWD/$skill" ~/.agents/skills/"$(basename "$skill")"
done
ln -sfn "$PWD/opencode/agents/searxng_researcher.md" ~/.config/opencode/agents/
ln -sfn "$PWD/opencode/instructions/deep-research.md" ~/.config/opencode/instructions/
```

OpenCode watches config, agent and skill files and reloads them on save;
run `/reload` in the TUI to force it. Verify with `opencode mcp list`
(server connected) and `opencode debug agents` (the `searxng_researcher`
agent is registered).

The vendored files assume the checkout at
`~/Repos/FivePebblesGPT/deep-re-searxng` (the researcher agent allows reads
of that directory through an `external_directory` permission). If you
cloned elsewhere, adjust the paths inside both files.

## 6. On-demand activation (recommended)

The socket-activated service starts the stack on the first connection and
stops it 15 minutes after the last one. Nothing runs while idle.

```bash
mkdir -p ~/.config/systemd/user
ln -s "$PWD/systemd/deep-re-searxng.service" ~/.config/systemd/user/
ln -s "$PWD/systemd/deep-re-searxng.socket" "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable --now deep-re-searxng.socket
curl --fail http://127.0.0.1:3000/health
```

To keep the entry socket available after a reboot without anyone logged in:

```bash
loginctl enable-linger "$USER"   # may require sudo
```

If your checkout is not at `~/Repos/FivePebblesGPT/deep-re-searxng`, tell the
service where it lives:

```bash
mkdir -p ~/.config/systemd/user/deep-re-searxng.service.d
cat > ~/.config/systemd/user/deep-re-searxng.service.d/location.conf <<'EOF'
[Service]
WorkingDirectory=/absolute/path/to/deep-re-searxng
EOF
systemctl --user daemon-reload
```

Stop the stack until the next connection with
`systemctl --user stop deep-re-searxng.service`; stay fully offline by also
stopping the socket.

## 7. IEEE Xplore adapter (optional)

IEEE's own search has far better precision than its metadata mirrors, but no
public API. The bundled adapter, in `IEEE2SearXNG/`, adds a `ieee xplore`
engine (`!ieeex`) backed by a dedicated headed-Chromium worker that reads
Xplore's public results page through the Xray tunnels. See
[IEEE2SearXNG/README.md](../IEEE2SearXNG/README.md) for how it works and its
limits.

To enable it:

1. In `searxng/settings.yml`, set `inactive: false` for `ieee xplore` (leave
   `disabled: true`; it stays available for explicit selection without
   joining category searches).
2. For manual runs:

   ```bash
   docker compose -p deep-re-searxng \
     -f compose.yaml -f IEEE2SearXNG/compose.ieee.yaml up -d --build --wait
   ```

3. For the on-demand service, link the bundled drop-in so activation uses
   both Compose files:

   ```bash
   ln -s "$PWD/IEEE2SearXNG/systemd/ieee-xplore.conf" \
     ~/.config/systemd/user/deep-re-searxng.service.d/ieee-xplore.conf
   systemctl --user daemon-reload
   systemctl --user stop deep-re-searxng.service   # reconnect to restart with the overlay
   ```

Try it:

```bash
curl -fsS 'http://127.0.0.1:8080/search?q=%21ieeex+%22phase+locked+loop%22+AND+jitter&format=json' \
  | jq '.results[0] | {title, journal, pubdate, authors}'
```

Results keep IEEE's native ordering and carry structured Paper fields
(authors, venue, year, DOI when shown). In MCP calls select it with
`"engines": "ieee xplore"` and `result_detail: "full"`.

## 8. Updating

```bash
git pull --ff-only
docker compose -p deep-re-searxng -f compose.yaml \
  [-f IEEE2SearXNG/compose.ieee.yaml] up -d --build --wait
```

For the on-demand service, run `systemctl --user stop deep-re-searxng.service`
first and let the next connection re-activate the stack. Your private files
survive updates untouched.

## Configuration reference

| Variable | Default | Purpose |
|---|---|---|
| `SEARXNG_SETTINGS_DIR` | `./searxng` | Directory containing your private `settings.yml` |
| `SEARXNG_PORT` | `8080` | SearXNG host port |
| `XRAY_SUBSCRIPTION_FILE` | `./.xray-subscription-url` | File holding the subscription URL |
| `XRAY_PROXY_USER` | `1000:1000` | User inside the proxy container; must be able to read the subscription file |
| `XRAY_NODE_REGEX` | `.*-hy2$` | Which subscription nodes to use |
| `XRAY_PROBE_URL` | `https://www.gstatic.com/generate_204` | URL used to measure node latency |
| `XRAY_DIRECT_DOMAINS` | measured list | Engine domains routed directly instead of through the tunnels; set to an empty string to tunnel everything |
| `IEEE_XPLORE_DIR` | `./IEEE2SearXNG` | Adapter location (override with an absolute path if moved) |
| `IEEE_XPLORE_PROXY` | `http://xray-proxy:12334` | Upstream proxy for the adapter's Chromium |

## Troubleshooting

- **`up --wait` hangs or fails on `xray-proxy`** — read
  `docker compose -p deep-re-searxng logs xray-proxy`. Typical causes: the
  subscription file is missing, the URL is not HTTPS, the fetch failed, or no
  node name matches `XRAY_NODE_REGEX`.
- **Searches return results from some engines only** — failing engines are
  listed under `unresponsive_engines` in the JSON response. Check
  `docker compose -p deep-re-searxng logs searxng`.
- **DuckDuckGo** — DDG serves an anomaly challenge to SearXNG's default
  firefox impersonation on every route; the bundled settings set
  `impersonate: chrome` for `duckduckgo web`, which works over the direct
  route. `duckduckgo news` and `duckduckgo images` hardcode the firefox
  impersonation upstream and stay blocked.
- **The direct-domain list is host-specific** — it was measured from one
  machine. If an engine misbehaves from your network, tune
  `XRAY_DIRECT_DOMAINS`: engine domains listed there bypass the tunnels, and
  an unlisted engine keeps using the fastest node.
- **Never expose this publicly** — the SearXNG limiter is disabled for local
  use and the MCP endpoints carry no authentication. Everything binds to
  `127.0.0.1`; keep it that way behind a trusted reverse proxy if you need
  remote access.
