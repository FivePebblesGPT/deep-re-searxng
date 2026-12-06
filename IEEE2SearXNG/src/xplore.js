import { chromium, errors } from "playwright";

const XPLORE = "https://ieeexplore.ieee.org";
const SEARCH_PATH = "/search/searchresult.jsp";

export class SearchError extends Error {
  constructor(code, status, message, retryAfter) {
    super(message);
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

// Runs in Chromium against the visible search results. Keep the selectors
// together so changes to Xplore's markup can be checked against a DOM fixture.
function readPage({ origin, searchPath, wait }) {
  const normalize = (text) => text?.replace(/\s+/g, " ").trim() ?? "";
  const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible";
  const nodes = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
  const text = (el) => normalize(el?.innerText);
  const firstText = (root, selector) => nodes(root, selector).map(text).find(Boolean) ?? "";

  const headings = nodes(document, "h1, h2, [role=alert]").map(text);
  if (headings.some((label) => /^(?:unusual traffic detected|access denied|request blocked|verify (?:that )?you are human|just a moment)/i.test(label))
    || /^(?:(?:IEEE Xplore[ -]+)?Access Denied|Just a moment[.…]*)$/i.test(document.title)
    || nodes(document, "#challenge-form, iframe[title*='captcha' i]").length) {
    return { state: "access_denied" };
  }
  if (location.origin !== origin || location.pathname !== searchPath) {
    return { state: "unexpected_layout" };
  }

  const root = document.querySelector("xpl-search-results, #results-blk, .List-results");
  if (root) {
    const loading = nodes(root, "[aria-busy=true], [role=progressbar], xpl-loading, .loading-spinner").length > 0;
    if (loading) return wait ? false : { state: "loading" };

    const results = new Map();
    const titles = nodes(root, [
      ".List-results-items h2 a[href], .List-results-items h3 a[href]",
      "xpl-results-item h2 a[href], xpl-results-item h3 a[href]",
      "h3.text-md-md-lh a[href], .art-abs-url[href]",
    ].join(", "));
    for (const link of titles) {
      const href = new URL(link.href);
      const id = href.origin === origin && href.pathname.match(/^\/(?:abstract\/)?document\/(\d+)\/?$/)?.[1];
      const title = text(link);
      if (!id || !title || results.has(id)) continue;

      const card = link.closest(".List-results-items, xpl-results-item, .result-item") ?? link.parentElement;
      const authors = nodes(card, [
        ".author a, .authors a, xpl-authors-name-list a, a[href*='/author/'], .author:not(:has(a, .author))",
      ].join(", ")).map((author) => text(author).replace(/[;,]$/, "").trim()).filter(Boolean);
      const venue = firstText(card, [
        ".publisher-info-container a, .publication-title a, a.publication-title, .publication-title",
        "a[href*='/xpl/tocresult.jsp'], a[href*='/xpl/RecentIssue.jsp'], a[href*='/xpl/conhome/']",
      ].join(", "));
      const fields = nodes(card, ".publisher-info-container, .result-year, .publication-year, .year");
      const year = fields.map((el) => {
        const label = text(el);
        return (label.match(/\bYear:\s*(\d{4})\b/i) ?? label.match(/^(\d{4})$/))?.[1];
      }).find(Boolean);
      const doiLink = nodes(card, "a[href^='https://doi.org/'], a[href^='https://dx.doi.org/'], a[href^='http://dx.doi.org/']").at(0);
      const doiUrl = doiLink ? new URL(doiLink.href).pathname.slice(1) : "";
      const doi = /^10\.\d{4,9}\/\S+$/i.test(doiUrl) ? doiUrl
        : text(card).match(/\bDOI\s*:\s*(10\.\d{4,9}\/[^\s,;]+)/i)?.[1];
      const snippet = firstText(card, ".twist-container > span, .abstract-text, .result-abstract, xpl-result-abstract p");
      results.set(id, {
        url: `https://ieeexplore.ieee.org/document/${id}`,
        title,
        authors: [...new Set(authors)],
        venue,
        year: year ? Number(year) : null,
        doi: doi ?? "",
        snippet,
      });
    }

    if (results.size) return { state: "results", results: [...results.values()] };
    const empty = /^(?:no (?:search )?results(?: (?:were )?found)?|0 results|your search (?:returned|yielded) no results|we were unable to find results)(?:[.!]| for\b|$)/i;
    const messages = nodes(root, "h1, h1.Dashboard-header > span, h2, h3, h4, p, [role=status], [class*='no-result' i]");
    if (!titles.length && messages.some((el) => empty.test(text(el)))) {
      return { state: "results", results: [] };
    }
  }

  return wait ? false : { state: "unexpected_layout" };
}

function retryAfterSeconds(header) {
  if (!header) return 0;
  if (/^\d+$/.test(header)) {
    const seconds = Number(header);
    return Number.isSafeInteger(seconds) && seconds <= 8e12 ? seconds : 0;
  }
  return Math.max(0, Math.ceil((Date.parse(header) - Date.now()) / 1000)) || 0;
}

export class XploreWorker {
  #browser;
  #launching;
  #active = 0;
  #retryAt = 0;
  #rateLimitDelay = 0;

  constructor({ proxy, executablePath, headless = true, timeout = 6500, concurrency = 2, origin = XPLORE } = {}) {
    this.launchOptions = { executablePath, headless, proxy: proxy ? { server: proxy } : undefined, timeout: 5000 };
    this.timeout = timeout;
    this.concurrency = concurrency;
    this.origin = origin;
  }

  async start() {
    if (this.#browser?.isConnected()) return this.#browser;
    this.#launching ??= chromium.launch(this.launchOptions)
      .then((browser) => { this.#browser = browser; return browser; })
      .finally(() => { this.#launching = undefined; });
    return this.#launching;
  }

  async close() {
    await this.#browser?.close();
  }

  #rateLimited() {
    return new SearchError("rate_limited", 429, "IEEE Xplore rate limit", Math.max(1, Math.ceil((this.#retryAt - Date.now()) / 1000)));
  }

  #checkStatus(response) {
    const status = response.status();
    const retryAfter = response.headers()["retry-after"];
    if (status === 429 || (status === 503 && retryAfter)) {
      if (Date.now() >= this.#retryAt) this.#rateLimitDelay = Math.min(300, Math.max(30, this.#rateLimitDelay * 2));
      const delay = Math.max(this.#rateLimitDelay, retryAfterSeconds(retryAfter));
      this.#retryAt = Math.max(this.#retryAt, Date.now() + delay * 1000);
      throw this.#rateLimited();
    }
    if ([401, 403, 407, 418, 451].includes(status)) {
      throw new SearchError("access_denied", 403, `IEEE Xplore denied access (HTTP ${status})`);
    }
    if (status >= 400) {
      throw new SearchError("upstream_error", 502, `IEEE Xplore returned HTTP ${status}`);
    }
  }

  async search(query, pageNumber) {
    if (Date.now() < this.#retryAt) throw this.#rateLimited();
    if (this.#active >= this.concurrency) {
      throw new SearchError("worker_busy", 503, "IEEE Xplore worker is at capacity", 1);
    }

    this.#active += 1;
    let context;
    try {
      const deadline = performance.now() + this.timeout;
      const remaining = () => Math.max(1, Math.floor(deadline - performance.now()));
      const browser = await this.start();
      context = await browser.newContext({ locale: "en-US" });
      const page = await context.newPage();
      const url = new URL(SEARCH_PATH, this.origin);
      url.searchParams.set("newsearch", "true");
      url.searchParams.set("queryText", query);
      if (pageNumber > 1) url.searchParams.set("pageNumber", String(pageNumber));

      // Observe the search UI's own fetches; do not call its JSON endpoint.
      const isSearchFetch = (request) => {
        const requestUrl = new URL(request.url());
        return requestUrl.origin === this.origin && requestUrl.pathname === "/rest/search"
          && ["fetch", "xhr"].includes(request.resourceType());
      };
      const pending = new Set();
      page.on("request", (request) => {
        if (isSearchFetch(request)) pending.add(request);
      });
      page.on("requestfinished", (request) => pending.delete(request));
      const upstreamFailure = new Promise((_, reject) => {
        page.on("requestfailed", (request) => {
          if (!pending.delete(request) || request.failure()?.errorText === "net::ERR_ABORTED") return;
          reject(new SearchError("upstream_error", 502, "IEEE Xplore search request failed"));
        });
        page.on("response", (response) => {
          if (!isSearchFetch(response.request())) return;
          try {
            this.#checkStatus(response);
          } catch (error) {
            reject(error);
          }
        });
      });

      const navigate = async () => {
        const response = await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: remaining() });
        if (response) this.#checkStatus(response);
        const input = { origin: this.origin, searchPath: SEARCH_PATH, wait: true };
        try {
          const handle = await page.waitForFunction(readPage, input, { timeout: remaining(), polling: 100 });
          return await handle.jsonValue();
        } catch (error) {
          if (!(error instanceof errors.TimeoutError)) throw error;
          const snapshot = await page.evaluate(readPage, { ...input, wait: false });
          if (snapshot.state === "unexpected_layout" && pending.size) return { state: "loading" };
          return snapshot;
        }
      };

      const snapshot = await Promise.race([navigate(), upstreamFailure]);
      switch (snapshot.state) {
        case "results":
          if (Date.now() >= this.#retryAt) this.#rateLimitDelay = 0;
          return snapshot.results;
        case "access_denied":
          throw new SearchError("access_denied", 403, "IEEE Xplore displayed an access denial");
        case "loading":
          throw new SearchError("timeout", 504, "IEEE Xplore search did not finish in time");
        default:
          throw new SearchError("unexpected_layout", 502, "IEEE Xplore did not display results or an empty-search message");
      }
    } catch (error) {
      if (error instanceof errors.TimeoutError) {
        throw new SearchError("timeout", 504, "IEEE Xplore navigation timed out");
      }
      throw error;
    } finally {
      try {
        await context?.close();
      } finally {
        this.#active -= 1;
      }
    }
  }
}
