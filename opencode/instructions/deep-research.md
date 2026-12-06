# Global Deep Re SearXNG workflow adapter

The global research skills are linked from
`~/Repos/FivePebblesGPT/deep-re-searxng/.agents/skills`.
The global `deep_re_searxng` MCP service is `http://127.0.0.1:3000/mcp`, backed by
the local Docker stack. The `searxng_researcher` subagent is read-only and uses
that service for web research. Adjust the checkout path below if your clone of
<https://github.com/FivePebblesGPT/deep-re-searxng> lives elsewhere.

- Start research only when requested and load the relevant research skill. The
  skill's delegation instructions authorize using `searxng_researcher` through
  the task tool. The parent owns filesystem writes; the worker returns findings.
- Imported skill references to `scripts/research/validate_json.py` resolve under
  the `research_companion` reference, **not the current research workspace**.
  Invoke the validator with the checkout's Python environment:
  `~/Repos/FivePebblesGPT/deep-re-searxng/.venv/bin/python
  ~/Repos/FivePebblesGPT/deep-re-searxng/scripts/research/validate_json.py
  -f <fields.yaml> -j <result.json>`.
- Keep outline/schema/results/reports in the user-selected research workspace,
  not in the tool's source checkout. Resolve a relative `execution.output_dir`
  from the outline's directory and report the actual output path.
- Give delegated researchers the current date, focused question/item, full field
  schema and output contract. Require JSON-only returns for research-deep items.
  Validate every new or resumed result before accepting it as complete.
- Preserve raw result JSON, source URLs, uncertainty flags and gaps when creating
  reports. Generated reports are research leads, not proof of full-text screening.
  Record the source version, access date and actual reading stage for citable claims.
- The canonical `fields.yaml` uses `field_categories`. Unsupported/empty schemas
  fail; without explicit `required` markers all fields are required. Explicit
  markers determine requiredness when present. Field coverage is not factual
  verification.
- If the MCP server is unavailable, inspect the deployment rather than silently
  switching search backends. Deployment configuration and commands are recorded
  in `~/Repos/FivePebblesGPT/deep-re-searxng/docs/install.md`.
