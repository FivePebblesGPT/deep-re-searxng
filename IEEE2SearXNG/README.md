# IEEE Xplore for SearXNG

This adapter searches IEEE Xplore's public results page with a dedicated Playwright Chromium worker. It passes Boolean query text through to Xplore and returns the visible document results in Xplore's order. SearXNG exposes them as [Paper results](https://docs.searxng.org/dev/result_types/main/paper.html), with canonical IEEE document URLs and available authors, venue (`journal`), year (`pubdate`), DOI, and snippet. Metadata that Xplore does not show on the results page is left empty.

## Search

- **SearXNG UI:** prepend `!ieeex` to a query, e.g. `!ieeex "phase locked loop" AND jitter`.
- **SearXNG JSON:**
  ```sh
  curl -fsSG http://127.0.0.1:8080/search \
    --data-urlencode 'q="phase locked loop" AND jitter' \
    --data-urlencode 'engines=ieee xplore' \
    --data 'format=json&pageno=1'
  ```
- **Deep Re SearXNG MCP:** call `searxng_web_search` with:
  ```json
  {
    "query": "\"phase locked loop\" AND jitter",
    "engines": "ieee xplore",
    "response_format": "json",
    "result_detail": "full",
    "pageno": 1
  }
  ```
  Full JSON retains Paper fields. Use `pageno` for pagination; the worker handles two searches at once by default, so larger parallel `pages` requests can exceed capacity.

IEEE Xplore is registered under `science` and `scientific publications`. It is available for explicit searches and disabled by default for category-wide searches. Generic SearXNG time-range filters are unsupported; Xplore query syntax is passed through.

## Run locally

```sh
npm ci
npx playwright install chromium
npm start
```

Set `IEEE_CHROMIUM_PATH=/usr/bin/chromium` to use an installed Chromium, or leave it unset to use Playwright's matching version. The worker listens on loopback by default. `IEEE_XPLORE_PROXY` optionally selects an upstream HTTP proxy. To match the container's browser mode on Linux, run `IEEE_XPLORE_HEADLESS=false xvfb-run -a npm start`.

```sh
curl -sSG http://127.0.0.1:8081/search \
  --data-urlencode 'query="phase locked loop" AND jitter' \
  --data 'page=1'
npm test
```

The worker reuses Chromium with a fresh context per search. It returns `200` with an empty array only for a recognized empty search. The endpoint reports timeouts, access denials (including IEEE's HTTP 418), unrecognized layouts, capacity, and upstream rate limits separately. A rate limit pauses upstream searches, using `Retry-After` when supplied. Browser tests use a local fixture and do not need IEEE access.

## Compose integration

1. Copy the engine entry from [`searxng/settings.fragment.yml`](searxng/settings.fragment.yml) into the existing SearXNG `engines:` list. Enable `json` in `search.formats` for MCP. Keep SearXNG's `outgoing.max_request_timeout` at least `8.0` seconds and the MCP HTTP timeout above that. The browser defaults to 6.5 seconds.
2. With this checkout nested at `deep-re-searxng/IEEE2SearXNG`, build and run from the `deep-re-searxng` root. The stack mounts `deep-re-searxng/searxng/settings.yml` by default:
   ```sh
   cd .. && docker compose -p deep-re-searxng \
     -f compose.yaml -f IEEE2SearXNG/compose.ieee.yaml up -d --build --wait
   ```
   Set `IEEE_XPLORE_DIR` to an absolute path if the adapter lives elsewhere.
3. If using the [socket-activated service in Deep Re SearXNG](../docs/install.md#6-on-demand-activation-recommended), link [`systemd/ieee-xplore.conf`](systemd/ieee-xplore.conf) as `~/.config/systemd/user/deep-re-searxng.service.d/ieee-xplore.conf`. Run `systemctl --user daemon-reload` and stop `deep-re-searxng.service` once so the next socket request uses the overlay.

SearXNG contacts the worker directly over the private Compose network. Chromium runs in headed mode on a virtual display and uses the stack's `http://xray-proxy:12334` as its upstream proxy by default. The worker port is not published. The browser runs as a non-root user in a read-only container with capabilities dropped and with writable temporary storage.
