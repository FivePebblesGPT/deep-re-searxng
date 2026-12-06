"""Load a private Hysteria2 subscription and start Xray's HTTP proxy."""

import base64
import binascii
import json
import os
import re
import sys
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

SUBSCRIPTION_FILE = Path("/run/secrets/xray-subscription")
CONFIG_FILE = Path("/tmp/xray-config.json")
MAX_SUBSCRIPTION_BYTES = 2 * 1024 * 1024
PORT = 12334


class HTTPSRedirectHandler(HTTPRedirectHandler):
    """Keep the secret subscription URL on TLS during redirects."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if urlsplit(newurl).scheme != "https":
            raise OSError("Subscription redirect must use HTTPS")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def fetch_subscription(url: str) -> bytes:
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname:
        raise ValueError("Expected an HTTPS subscription URL")
    opener = build_opener(HTTPSRedirectHandler())
    try:
        with opener.open(Request(url, headers={"User-Agent": "Xray"}), timeout=12) as response:
            data = response.read(MAX_SUBSCRIPTION_BYTES + 1)
    except (OSError, ValueError) as exc:
        raise ValueError(f"Could not fetch the subscription ({type(exc).__name__})") from None
    if len(data) > MAX_SUBSCRIPTION_BYTES:
        raise ValueError("Subscription response is too large")
    return data


def subscription_outbounds(data: bytes, match_name: re.Pattern[str]) -> list[dict[str, Any]]:
    try:
        text = data.decode("utf-8-sig")
        if "://" not in text:
            encoded = "".join(text.split())
            padded = encoded + "=" * (-len(encoded) % 4)
            text = base64.b64decode(padded, altchars=b"-_", validate=True).decode("utf-8-sig")
    except (UnicodeError, binascii.Error):
        raise ValueError("Expected a plain-text or base64 list of proxy share links") from None

    outbounds = []
    skipped = 0
    for line in text.splitlines():
        line = line.strip()
        if not line.startswith(("hysteria2://", "hy2://")):
            continue
        if not match_name.search(unquote(line.partition("#")[2])):
            continue
        try:
            uri = urlsplit(line)
            host = uri.hostname
            port = uri.port if uri.port is not None else 443
            auth = unquote(uri.netloc.rpartition("@")[0])
            options = parse_qs(uri.query, keep_blank_values=True)
            unsupported = options.keys() - {"sni", "insecure"}
            if not host or not port or not auth or unsupported or options.get("insecure", ["0"]) != ["0"]:
                raise ValueError("Unsupported Hysteria2 link")
        except ValueError:
            skipped += 1
            continue

        outbounds.append({
            "tag": f"hy2-{len(outbounds)}",
            "protocol": "hysteria",
            "settings": {"version": 2, "address": host, "port": port},
            "streamSettings": {
                "network": "hysteria",
                "security": "tls",
                "tlsSettings": {
                    "serverName": options.get("sni", [host])[0] or host,
                    "alpn": ["h3"],
                    "useSystemCA": True,
                },
                "hysteriaSettings": {"version": 2, "auth": auth},
            },
        })

    if skipped:
        print(f"Skipped {skipped} matching links with unsupported Hysteria2 options", file=sys.stderr)
    if not outbounds:
        raise ValueError("No matching Hysteria2 profiles with verified TLS were found")
    return outbounds


DEFAULT_DIRECT_DOMAINS = [
    # Measured working from the host network without a tunnel. DDG challenges
    # the Hysteria2 egress IPs; the rest keep tunnel bandwidth free for the
    # engines that need it. ieeexplore.ieee.org stays on the tunnels: IEEE's
    # rate limiting accepts the current tunnel egress but rejected the direct
    # one. semanticscholar (HTTP 403 direct) and dblp (challenged on both
    # routes) also stay on the tunnels.
    "duckduckgo.com",
    "wikipedia.org",
    "wikidata.org",
    "api.crossref.org",
    "api.openalex.org",
    "ncbi.nlm.nih.gov",
    "doaj.org",
    "api.stackexchange.com",
    "stackoverflow.com",
    "arxiv.org",
    "bing.com",
    "google.com",
]
"""Domain suffixes routed through the direct (freedom) outbound."""

_DOMAIN_PATTERN = re.compile(r"^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$")


def parse_direct_domains(raw: str | None) -> list[str]:
    """Turn XRAY_DIRECT_DOMAINS into a validated domain list (None = defaults)."""
    if raw is None:
        return list(DEFAULT_DIRECT_DOMAINS)
    domains = [domain.strip().lower() for domain in raw.split(",") if domain.strip()]
    for domain in domains:
        if not _DOMAIN_PATTERN.fullmatch(domain):
            raise ValueError(f"Not a domain name: {domain!r}")
    return domains


def proxy_config(
    outbounds: list[dict[str, Any]],
    probe_url: str,
    direct_domains: list[str] | None = None,
) -> dict[str, Any]:
    rules = []
    if direct_domains:
        # First match wins: known direct-friendly engines bypass the tunnels.
        rules.append({
            "type": "field",
            "inboundTag": ["http-proxy"],
            "domain": [f"domain:{domain}" for domain in direct_domains],
            "outboundTag": "direct",
        })
    rules.append({"type": "field", "inboundTag": ["http-proxy"], "balancerTag": "fastest-hy2"})
    return {
        "log": {"loglevel": "warning", "access": "none"},
        "inbounds": [{"tag": "http-proxy", "listen": "0.0.0.0", "port": PORT, "protocol": "http"}],
        "outbounds": [
            {"tag": "unavailable", "protocol": "blackhole"},
            {"tag": "direct", "protocol": "freedom"},
            *outbounds,
        ],
        "observatory": {
            "subjectSelector": ["hy2-"],
            "probeUrl": probe_url,
            "probeInterval": "60s",
            "enableConcurrency": True,
        },
        "routing": {
            "rules": rules,
            "balancers": [{
                "tag": "fastest-hy2",
                "selector": ["hy2-"],
                "fallbackTag": "unavailable",
                "strategy": {"type": "leastPing"},
            }],
        },
    }


def main() -> None:
    try:
        match_name = re.compile(os.getenv("XRAY_NODE_REGEX", r".*-hy2$"))
    except re.error:
        sys.exit("XRAY_NODE_REGEX is not a valid regular expression")

    probe_url = os.getenv("XRAY_PROBE_URL", "https://www.gstatic.com/generate_204")
    try:
        url = urlsplit(probe_url)
        if url.scheme != "https" or not url.hostname or url.username is not None:
            raise ValueError("XRAY_PROBE_URL must be an HTTPS URL without credentials")
        direct_domains = parse_direct_domains(os.getenv("XRAY_DIRECT_DOMAINS"))
        data = fetch_subscription(SUBSCRIPTION_FILE.read_text().strip())
        outbounds = subscription_outbounds(data, match_name)
        os.umask(0o077)
        CONFIG_FILE.write_text(json.dumps(proxy_config(outbounds, probe_url, direct_domains)))
    except (OSError, UnicodeError, ValueError) as exc:
        sys.exit(f"Xray bootstrap: {exc}")

    if direct_domains:
        print(f"Xray loaded {len(outbounds)} matching Hysteria2 profiles and {len(direct_domains)} direct-routed domains", flush=True)
    else:
        print(f"Xray loaded {len(outbounds)} matching Hysteria2 profiles; selecting by lowest HTTP probe latency", flush=True)
    os.execvp("xray", ["xray", "run", "-config", str(CONFIG_FILE)])


if __name__ == "__main__":
    main()
