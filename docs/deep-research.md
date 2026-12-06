# Deep research setup

Deep Re SearXNG combines the upstream MCP server with a local search stack and
six research skills. The source repository is
<https://github.com/FivePebblesGPT/deep-re-searxng>; see [NOTICE.md](../NOTICE.md)
for the integrated upstream revisions. Node.js 22+ is required for Node development.

## Local stack

From this repository, start SearXNG, Valkey and the fork's HTTP MCP server:

```bash
test -e searxng/settings.yml || (umask 077; cp searxng/settings.example.yml searxng/settings.yml)
test -e .xray-subscription-url || { umask 077; : > .xray-subscription-url; }
docker compose -f compose.yaml up -d --build --wait
docker compose -f compose.yaml ps
curl --fail http://127.0.0.1:3010/health
curl --fail 'http://127.0.0.1:8080/search?q=searxng&format=json'
```

Fill `searxng/settings.yml` (see below) and put your subscription URL on the
single line of `.xray-subscription-url` before the first start; the stack
requires both files.

SearXNG JSON search is enabled in `searxng/settings.yml`. Replace its example
`server.secret_key` for your deployment. Compose sets the internal
`SEARXNG_URL=http://searxng:8080`; `SEARXNG_PORT` changes the SearXNG host port.
Set `SEARXNG_SETTINGS_DIR` to an absolute path to mount private SearXNG settings
outside the checkout. Docker support and access to image/build dependencies are
required.

The MCP container listens on port 3000 and is published on host port 3010.
Standalone clients use `http://127.0.0.1:3010/mcp`. In a socket-activated
installation, the proxy owns host port 3000 and forwards to 3010; clients use
`http://127.0.0.1:3000/mcp`. Both modes use the same `compose.yaml`. The
containers have no automatic restart policy so the proxy can manage their
lifecycle.

### Socket activation

The user service and socket live in [`systemd/`](../systemd). From this checkout:

```bash
mkdir -p "$HOME/.config/systemd/user"
ln -s "$PWD/systemd/deep-re-searxng.service" "$HOME/.config/systemd/user/"
ln -s "$PWD/systemd/deep-re-searxng.socket" "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable --now deep-re-searxng.socket
```

The service expects `~/Repos/FivePebblesGPT/deep-re-searxng` as its working
directory. If the checkout lives elsewhere, override `WorkingDirectory` with
a service drop-in. Set `COMPOSE_FILE` in a drop-in to select additional Compose
files for both startup and shutdown.

### Route SearXNG through the Xray proxy

All outbound engine traffic goes through the bundled `xray-proxy` service: an
Xray HTTP proxy on `http://xray-proxy:12334` that dials Hysteria2 tunnels from a
private subscription and picks the fastest healthy node.

Save the subscription URL as the only line of `.xray-subscription-url` in the
repository root. This file is excluded from Git and Docker builds. Set
`XRAY_SUBSCRIPTION_FILE` to use a different file. Make the file readable only
by the user in `XRAY_PROXY_USER` (default `1000:1000`; the systemd user service
uses your UID and GID). The URL is mounted as a secret, and Xray's generated
configuration lives in temporary container storage.

The proxy accepts HTTPS subscriptions that return plain-text or
base64-encoded Hysteria2 share links using verified TLS. At startup it filters
decoded node names by `XRAY_NODE_REGEX` (default `.*-hy2$`), then Xray's
`leastPing` balancer selects the healthy tunnel with the lowest measured HTTPS
probe latency. The probe URL defaults to
`https://www.gstatic.com/generate_204` and can be set with `XRAY_PROBE_URL`.
If every matching tunnel is down, unmatched requests fail without a direct
fallback.

Domains in `XRAY_DIRECT_DOMAINS` bypass the tunnels through a `freedom`
outbound. The default list holds the engines measured to work from the host
network (DuckDuckGo, Wikipedia, Crossref, OpenAlex, PubMed, DOAJ, Stack
Overflow, arXiv, Bing, Google); set the variable to a comma-separated list to
replace it, or to an empty string to route everything through the tunnels.
IEEE Xplore intentionally stays on the tunnels.

DuckDuckGo serves its anomaly challenge to SearXNG's default firefox
impersonation on every route; the bundled example settings set
`impersonate: chrome` for `duckduckgo web`, which works from the direct route.
`duckduckgo news` and `duckduckgo images` hardcode the firefox impersonation
upstream and stay blocked.

### IEEE Xplore adapter

The optional [IEEE2SearXNG](../IEEE2SearXNG) adapter lives at `IEEE2SearXNG/`
(part of this repository; its directory-local `.gitignore` keeps build
artifacts out, and the root `.dockerignore` keeps it out of the MCP image
context). It adds a Playwright worker that searches IEEE Xplore's results
page with headed Chromium through the Xray tunnels, plus the
`ieee xplore` engine (`!ieeex`). Apply its overlay from this checkout:

```bash
docker compose -p deep-re-searxng \
  -f compose.yaml -f IEEE2SearXNG/compose.ieee.yaml up -d --build --wait
```

For socket activation, link `IEEE2SearXNG/systemd/ieee-xplore.conf` into
`~/.config/systemd/user/deep-re-searxng.service.d/` — it sets
`COMPOSE_FILE=compose.yaml:IEEE2SearXNG/compose.ieee.yaml` for both startup
and shutdown. See the adapter's own [README](../IEEE2SearXNG/README.md) for
engine registration and limits.

### Recovering a local deployment

If the stack no longer starts after moving or adapting it to another agent host:

1. Run `docker compose -f compose.yaml config --quiet`. Restore a missing
   `compose.yaml` from version control before rebuilding.
2. Inspect `docker compose -f compose.yaml ps` and `logs` using the same project
   name and `SEARXNG_SETTINGS_DIR` as the launcher.
3. For a socket-activated deployment, check both the listener and its backend.
   A live proxy can accept connections even after its containers have stopped.
   With `systemd-socket-proxyd`, use `--exit-idle-time=15min` and a service
   `ExecStopPost` that stops Compose. This keeps shutdown in the service lifecycle
   and lets the listening socket activate the stack on the next request. A
   separate timer that stops only the containers leaves a stale proxy behind.
4. Verify `/health`, then make real MCP search and URL-read calls. For source
   development, `SEARXNG_LIVE_URL=http://127.0.0.1:8080 npm run test:e2e` also
   exercises the live search backend. A socket-activated installation should
   additionally pass a connect → idle shutdown → reconnect cycle.

## Python and local development

The parent research agent runs the validator, so install its Python dependency:

```bash
uv venv .venv
uv pip install --python .venv/bin/python -r requirements.txt
.venv/bin/python scripts/research/validate_json.py --help
```

Activate that environment when invoking skill commands that use `python`.
For local Node development, run `npm ci`, `npm run lint`, `npm run build` and
`npm test`. The research asset tests also use Python/PyYAML, so run tests with
the virtual environment activated. Building the Node package does not package
the repo-scoped skills or Python scripts into the npm CLI artifact.

## Agent setup

Codex loads the repo-scoped `.codex/config.toml` and
`.codex/agents/searxng-researcher.toml` after you trust/open this project. Skills
live under `.agents/skills/`; `searxng_researcher` returns findings without writing
files. The parent owns outline/result/report writes and validation.

Other agent hosts must register the HTTP MCP endpoint and adapt the agent and
skill discovery paths. Preserve the parent/worker boundary and resolve
`scripts/research/validate_json.py` relative to this repository, not an unrelated
research workspace. The server tools remain:

- `searxng_web_search`
- `searxng_search_suggestions`
- `searxng_instance_info`
- `web_url_read`

See [client configuration recipes](client-configurations.md) for MCP-only
OpenCode and other client examples. MCP registration alone does not install a
delegated researcher or the research skills.

## Workflow

For a focused question, invoke `delegated-research`. For a multi-item investigation:

1. `research`: define a topic and create `outline.yaml` and `fields.yaml`.
2. Optionally use `research-add-items` or `research-add-fields` to refine scope.
3. `research-deep`: delegate source-backed findings, write result JSON and validate it.
4. `research-report`: synthesize valid results and report uncertainty/omissions.

In Codex, the invocation sequence is `$research`, `$research-deep`, and
`$research-report`. Other hosts can load the skills by name. Keep source URLs,
versions/access dates and actual reading stages; a report is not proof that papers
were screened in full text.

The canonical field schema remains:

```yaml
field_categories:
  - category: Basic Info
    fields:
      - name: name
        description: Canonical item name
        required: true
```

Validate an item with:

```bash
.venv/bin/python scripts/research/validate_json.py \
  -f /path/to/topic/fields.yaml -j /path/to/topic/results/item.json
```

Unsupported or empty field schemas fail rather than silently checking zero
fields. If no field has an explicit `required` marker, all fields are required;
otherwise those markers determine requiredness. Use explicit `required: false`
for optional fields. Field coverage is not factual/source verification.
