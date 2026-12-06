import { createServer } from "node:http";
import { once } from "node:events";

export async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

export async function startFixture() {
  const requests = [];
  const server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url, "http://localhost");
    if (pathname === "/rest/search") {
      response.writeHead(429, { "Retry-After": "75" }).end();
      return;
    }
    if (pathname !== "/search/searchresult.jsp") {
      response.writeHead(404).end();
      return;
    }

    const query = searchParams.get("queryText");
    const page = searchParams.get("pageNumber");
    requests.push({ query, page, newSearch: searchParams.get("newsearch") });
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    switch (query) {
      case "blocked":
        response.writeHead(418).end("<h1>Unusual Traffic Detected (Error 418)</h1>");
        return;
      case "challenge":
        response.end("<h1>Access Denied</h1>");
        return;
      case "rate limit":
        response.end("<xpl-search-results></xpl-search-results><script>fetch('/rest/search')</script>");
        return;
      case "loading":
        response.end("<xpl-search-results><div aria-busy='true'>Loading search results</div></xpl-search-results>");
        return;
      case "changed":
        response.end("<xpl-search-results><h2>Search Results</h2><a href='/document/333'>Unrecognized card</a></xpl-search-results>");
        return;
      case "empty":
        response.end("<xpl-search-results><p>No results found.</p></xpl-search-results>");
        return;
    }

    const secondPage = page === "2";
    const markup = secondPage ? `
      <xpl-results-item><h3><a href="/document/101#citations">Page two</a></h3></xpl-results-item>
    ` : `
      <xpl-results-item class="List-results-items">
        <h3 class="text-md-md-lh"><a href="/abstract/document/203?arnumber=203">An <em>IEEE</em> paper</a></h3>
        <div class="authors"><a href="/author/42">Ada Example;</a> <a href="/author/14">Grace Example</a></div>
        <div class="publisher-info-container"><a href="/xpl/tocresult.jsp?isnumber=1">IEEE Example Journal</a> | Year: 2024</div>
        <p class="description">A &amp; B.</p>
        <a href="https://doi.org/10.1109/EXAMPLE.123">DOI</a>
        <span hidden class="publication-year">1900</span>
      </xpl-results-item>
      <xpl-results-item class="List-results-items">
        <h3><a href="/document/190">Another IEEE paper</a></h3>
      </xpl-results-item>
      <xpl-results-item><h3><a href="/document/203">Duplicate link</a></h3></xpl-results-item>
      <xpl-results-item><h3><a href="https://example.test/document/303">External link</a></h3></xpl-results-item>
    `;
    response.end(`<xpl-search-results><div id="results"></div></xpl-search-results>
      <script>setTimeout(() => { document.querySelector('#results').innerHTML = ${JSON.stringify(markup)}; }, 250)</script>`);
  });

  return { server, requests, origin: await listen(server) };
}
