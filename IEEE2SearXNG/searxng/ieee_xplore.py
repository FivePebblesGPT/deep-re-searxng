# SPDX-License-Identifier: AGPL-3.0-or-later
"""Search the public IEEE Xplore interface through the private browser worker."""

import re
import typing as t
from urllib.parse import urlencode

from curl_cffi.requests.exceptions import Timeout
from lxml.etree import ParserError
from searx.exceptions import (
    SearxEngineAccessDeniedException,
    SearxEngineAPIException,
    SearxEngineTooManyRequestsException,
)
from searx.result_types import EngineResults

if t.TYPE_CHECKING:
    from searx.extended_types import SXNG_Response
    from searx.search.processors import OnlineParams

about = {
    "website": "https://ieeexplore.ieee.org/",
    "use_official_api": False,
    "require_api_key": False,
    "results": "HTML",
}

categories = ["science", "academic", "scientific publications"]
paging = True
timeout = 8.0
worker_url = "http://ieee-xplore:8081"
network = {"enable_http": True, "proxies": {}, "retries": 0}
_article_url = re.compile(r"https://ieeexplore\.ieee\.org/document/\d+")


def request(query: str, params: "OnlineParams") -> None:
    args = urlencode({"query": query, "page": params["pageno"]})
    params["url"] = f"{worker_url.rstrip('/')}/search?{args}"
    params["raise_for_httperror"] = False


def response(resp: "SXNG_Response") -> EngineResults:
    try:
        payload = resp.json()
    except ValueError as exc:
        raise ParserError("Invalid IEEE Xplore worker JSON") from exc

    if not isinstance(payload, dict):
        raise ParserError("Invalid IEEE Xplore worker response")

    error = payload.get("error")
    if resp.status_code == 429 and error == "rate_limited":
        retry_after = resp.headers.get("Retry-After", "")
        delay = int(retry_after) if re.fullmatch(r"[0-9]{1,13}", retry_after) else 30
        raise SearxEngineTooManyRequestsException(suspended_time=max(1, delay), message="IEEE Xplore rate limit")
    if error == "access_denied":
        raise SearxEngineAccessDeniedException(suspended_time=60, message="IEEE Xplore denied access")
    if error == "timeout":
        raise Timeout("IEEE Xplore search timed out")
    if error == "unexpected_layout":
        raise ParserError("IEEE Xplore search page layout is unrecognized")
    if error == "worker_busy":
        raise SearxEngineAPIException("IEEE Xplore worker is at capacity")
    if resp.status_code != 200 or not isinstance(payload.get("results"), list):
        raise SearxEngineAPIException("IEEE Xplore worker could not complete the search")

    results = EngineResults()
    for row in payload["results"]:
        if not isinstance(row, dict):
            raise ParserError("Invalid IEEE Xplore paper")
        url, title = row.get("url"), row.get("title")
        if not isinstance(url, str) or not _article_url.fullmatch(url) or not isinstance(title, str) or not title:
            raise ParserError("Invalid IEEE Xplore paper URL or title")

        authors = row.get("authors")
        year = row.get("year")
        year_text = str(year) if type(year) is int and 1000 <= year <= 9999 else ""
        results.add(results.types.Paper(
            url=url,
            title=title,
            authors=[author for author in authors if isinstance(author, str)] if isinstance(authors, list) else [],
            journal=str(row.get("venue") or ""),
            doi=str(row.get("doi") or ""),
            content=str(row.get("snippet") or ""),
            pubdate=year_text,
            metadata=year_text,
        ))

    return results
