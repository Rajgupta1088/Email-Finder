# Email Marketing CMS

A self-hosted application for finding business contacts published on public pages. Category and Formula Search generate provider queries and scan permitted home, contact, about, services, directory and business profile pages, plus text-based PDFs. The app stores searches and results in a local SQLite file or a configured MongoDB database.

> **Important:** an extracted address is not verified, guaranteed to be current, or guaranteed deliverable. Use collected information lawfully and follow applicable privacy, marketing, and website terms. The crawler honors `robots.txt`, does not access sign-in pages, and rejects private/internal network destinations.

## Email verification

The local verifier checks the address syntax, resolves the domain’s mail routing, and asks its mail server whether it accepts the address. It uses outbound TCP port 25 and ends the SMTP session before sending any message. You can set `SMTP_HELO_NAME` and `SMTP_PROBE_FROM` in the server’s `.env` to use a hostname and address on a domain you control. [SMTP specification](https://datatracker.ietf.org/doc/html/rfc5321)

**Auto Finder** counts unique published addresses toward the target and displays the verified count separately. The other Finder modes count **Verified** addresses toward the target. Verified means the receiving server accepted the target and explicitly rejected a random control address as nonexistent. Catch-all, temporary failures, policy blocks, and ambiguous replies are recorded separately. **Verify selected** can also check older results. The app reuses conclusive responses for seven days and inconclusive responses for ten minutes.

## Architecture

- `frontend/`: React 18, Vite, Material UI, React Router, Axios.
- `backend/`: Node.js, Express, SQLite or Mongoose, Cheerio, Axios.
- Category Search checks [Overture Places](https://docs.overturemaps.org/guides/places/) first when the country and city can be matched. It queries the public catalog and area-relevant GeoParquet files for websites, then scans the actual company pages. Overture data credits are listed in its [attribution guide](https://docs.overturemaps.org/attribution/). City lookup uses [GeoNames](https://www.geonames.org/) data distributed by `all-the-cities`.
- Further website discovery defaults to the public Wikidata Action API. Eligible freight searches also use the [FIATA members directory](https://fiata.org/directory/). Country-wide fintech searches for India start with company websites published in the [FACE member directory](https://faceofindia.org/membership/). For other web discovery options, use a search provider that authorizes your intended use. [Brave API terms](https://api-dashboard.search.brave.com/terms-of-service) · [SearXNG Search API](https://docs.searxng.org/dev/search_api.html)
- An existing `MONGODB_URI` or `MONGO_URI` takes precedence over SQLite. Without one, the API creates `.data/email-finder.sqlite` automatically and uses it across restarts.

## Prerequisites

- Node.js 22.13+ or 24+ and npm.
- Internet access for website discovery and crawling.

## Local setup

### Sign-in and user accounts

The default Super Admin login email is `admin@emailmarketing.test`. Set `SUPER_ADMIN_EMAIL` before first startup or before migrating a username-only Super Admin to choose a different address. Set `SUPER_ADMIN_PASSWORD` before first startup to supply a password of at least 12 characters. Otherwise, the generated password is written to `.data/super-admin-credentials.txt` by default, alongside the configured SQLite data path. Keep this file private. Existing accounts keep their passwords.

Sign in as Super Admin and open **User Management** to create accounts using email addresses. Older accounts with a plain username can use **Set login email** to enable email sign-in with the existing password. Regular users run Auto Finder with a personal Exa key and see their own searches, contacts, dashboard counts, and exports. Super Admin can see all records and filter Search History and Email Results by account. Existing records without ownership metadata remain available to Super Admin. For HTTPS deployments set `AUTH_SECURE_COOKIE=true`.

Set `EXA_KEY_ENCRYPTION_SECRET` to a persistent Base64-encoded 32-byte secret before saving personal keys. Use the same secret on every server that uses the same database. Regular users save keys in Email Finder. Super Admin search providers use server-side environment variables such as `EXA_API_KEY` and `SERPAPI_FINDER_API_KEY`.

For Docker, set `SUPER_ADMIN_PASSWORD` in the local `.env` before starting Compose so the initial password is available outside the container.

API clients sign in with `POST /api/auth/login`, sending `email` and `password` as JSON. Email matching is case-insensitive. Preserve the session cookie and include `X-Finder-Request: 1` on write requests. `GET /api/auth/me` shows the current account and `POST /api/auth/logout` revokes the active session.

Regular users can save or replace their key with `PUT /api/auth/exa-key` and a JSON `key` field. Account responses report `exaKeyConfigured`. Search start returns `409` with `EXA_KEY_REQUIRED` when a personal key is missing. Super Admin can pass `ownerId` to the history, email list, category, and export endpoints. Use `superadmin` for records created through the admin tools or before ownership tracking.

After `npm install` on a fresh checkout, start the frontend and API with:

```sh
npm run dev
```

Open <http://localhost:5175/finder>. The API runs on port `4002` by default, and Vite proxies `/api` to it. Development uses the built-in defaults without a `.env` file. On Windows, use `npm.cmd run dev` if PowerShell blocks `npm.ps1`.

### Start services separately

```sh
npm run dev:api
npm run dev:web
```

## Deploy one free web service on Render

The root `render.yaml` defines one **Free Node Web Service** from the `development` branch. Node serves the built dashboard and the API on the same HTTPS URL. MongoDB Atlas stores users, sessions, emails, jobs, and checkpoints. Deploy the repository root because Vite also imports shared code from `chrome-extension/`.

1. Create or reuse a [MongoDB Atlas Free cluster](https://www.mongodb.com/docs/atlas/tutorial/deploy-free-tier-cluster/). Create a database user with read/write access to the application database. Include that database name in the Atlas connection string, for example `/email_finder`. URL-encode any special characters in the password.
2. In Render, choose **New → Blueprint**, connect the repository, and select `development`. Supply `MONGODB_URI`, `SUPER_ADMIN_EMAIL`, and a `SUPER_ADMIN_PASSWORD` of 12–128 characters when prompted. These are service environment variables. The password initializes a new Super Admin account. An existing account keeps its password.
3. In the Render service, open **Connect → Outbound**. Add the listed CIDR ranges to the [Atlas project IP access list](https://www.mongodb.com/docs/atlas/security/ip-access-list/). If the first deploy starts before the allowlist is in place, redeploy once Atlas access is configured. [Render outbound IPs](https://render.com/docs/outbound-ip-addresses)
4. If using a keyed Exa subscription, add `EXA_API_KEY` under the service's **Environment** settings and redeploy. The default provider is `wikidata`, and Auto Finder web research uses Exa. The existing keyless Exa path is rate-limited. Set `SEARCH_PROVIDER=exa` if you want Exa as the default for ordinary web discovery as well. Keep provider keys and database credentials out of Git and `VITE_` variables, which are public in the browser build.
5. Open the service URL, sign in, and run a small **Auto Finder** search. Check that the job and contact list survive a restart. Git pushes leave deployment timing under your control because application auto-deploy is disabled in the Blueprint.

For manual setup, choose a **Free Web Service**, leave **Root Directory** blank, and configure these same settings. Render supplies `PORT` and `RENDER_EXTERNAL_URL`. Set `CLIENT_ORIGIN` only if you need to override the default origin, such as for a custom domain or an additional frontend.

| Service setting | Value |
|---|---|
| Runtime and version | Node, `NODE_VERSION=24.x` |
| Build command | `npm ci --include=dev && npm run build` |
| Start command | `exec node backend/src/server.js` |
| Health check path | `/health` |
| App mode | `NODE_ENV=production` |
| Dependency install | `SKIP_INSTALL_DEPS=true` so the build command runs the lockfile install once |
| Job concurrency | `JOB_CONCURRENCY=1`, `BULK_SEARCH_WORKERS=3` |

The start command runs the same entry point as `npm start` directly so Node receives Render's shutdown signal. The app listens on `0.0.0.0:$PORT`, enables secure session cookies, and fails startup on Render if the frontend build or MongoDB is unavailable. `/health` serves a lightweight liveness response. `/api/health` remains available for diagnosing provider and database connectivity. [Blueprint reference](https://render.com/docs/blueprint-spec) · [Render shutdown behavior](https://render.com/docs/deploys#graceful-shutdown)

Super Admins can manage independent GitHub Actions health checks under **Auto Keep-Alive**. Follow [the keep-alive setup guide](KEEPALIVE_SETUP.md) to configure reporting and enable the schedule.

- **Bulk searches.** MongoDB stores saved contacts, completed location and site checkpoints, query progress, and provider retry times. A worker lease stops overlapping Render deploys from processing the same queue. On shutdown the worker stops taking new work and cancels in-flight requests. On startup it reads pending jobs from Atlas. Work interrupted before a checkpoint can be retried. Standard searches track progress more coarsely and may revisit sources. Render Free sleeps after 15 minutes without incoming traffic, so a sleeping app resumes jobs on the next wake-up. This tier is best for demos and smaller runs. Sustained collection of 20,000 contacts per day depends on uptime, available sources, provider quotas, and database capacity. [Render Free limits](https://render.com/docs/free) · [Atlas Free limits](https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/)
- **Email verification.** Render blocks outbound TCP port 25. Syntax and DNS checks still run, and a routable address without a mailbox verdict remains **Unknown**. Auto Finder counts published addresses. Workflows that target verified addresses may stop short, and verified-only exports only include addresses already verified. Local and container deployments retain SMTP verification when their networks allow it. [Render Free networking limits](https://render.com/docs/free#other-limitations)
- **SearXNG.** The Blueprint omits it. The default sources and Exa work independently of SearXNG. If you choose SearXNG, host it separately with HTTPS and JSON search enabled, then set `SEARCH_PROVIDER=searxng`, `SEARXNG_URL`, and `SEARXNG_API_TOKEN` if required. The Compose setup below is still available.
- **Storage and uploads.** There is no server-side file upload directory. Searches use JSON input, crawled pages and PDFs are processed in memory, and CSV/TXT exports are generated on demand. Render's filesystem is ephemeral. Use Atlas for durable data and plan a separate migration if you want to carry over local SQLite results or accounts. [Render Free filesystem limits](https://render.com/docs/free#local-files-lost-on-redeploy)

## Optional container deployment

`docker-compose.yml` runs MongoDB, SearXNG, the Node API, and an Nginx-served production frontend. MongoDB data is stored in the `mongo_data` named volume and the API connects to the `mongo` service. SearXNG reads `searxng/settings.yml`. Set `SEARXNG_SECRET` in `.env` before starting this deployment.

```sh
docker compose up --build -d
```

The dashboard is at <http://localhost:3000>, with the API on port `4000` and SearXNG on port `8080`.

The settings enable SearXNG's JSON response format and include Brave and DuckDuckGo engine entries. Engine names, availability, service policies, and results can vary by SearXNG version and network. Review the SearXNG admin UI and logs at <http://localhost:8080> and only enable engines you are authorized and able to use. Do not configure CAPTCHA bypasses or attempt to evade upstream access restrictions. You can edit `searxng/settings.yml` to add or disable supported SearXNG engines; restart the service after changes:

```sh
docker compose restart searxng
docker compose logs -f searxng
```

The API uses `SEARXNG_URL` and requests `/search?format=json`. Confirm JSON works by opening <http://localhost:8080/search?q=home%20care%20Belleville&format=json>. SearXNG may rate-limit or return no results when its selected upstream engines are unavailable.

## Configuration

Backend variables (all are optional; defaults shown in `.env.example`):

| Variable | Purpose |
|---|---|
| `PORT` | API port (default `4002`) |
| `WEB_PORT` | Vite port (default `5175`) |
| `CLIENT_ORIGIN` | CORS origin allowlist for host-based development |
| `MONGODB_URI` / `MONGO_URI` | Optional external MongoDB connection for existing data |
| `DATABASE_FILE` | SQLite file path, relative to the project root or absolute |
| `SEARCH_PROVIDER` | `wikidata` (default), `exa`, `brave`, `searxng`, or `google`. Auto Finder uses Exa for web research when the setting is `wikidata`. The Google Search tab selects Google for that job. |
| `OVERTURE_ENABLED` | Enables Overture Places as the first source for Category Search with a recognized city and country. Set `false` to disable. |
| `OVERTURE_TIMEOUT_MS` | Time budget for one Overture lookup (default 90000 ms). The storage host must support HTTP range requests. |
| `GOOGLE_SEARCH_API_KEY` / `GOOGLE_SEARCH_ENGINE_ID` | Backend Google Custom Search credentials for an existing eligible project and its search engine |
| `GOOGLE_PLACES_API_KEY` | Key with Places API (New) enabled and Google Cloud billing. Falls back to `GOOGLE_SEARCH_API_KEY` when omitted. |
| `SERPAPI_FINDER_API_KEY` | Key for the dedicated **SerpApi** tab. The tab can also use an existing `SERPAPI_API_KEY`. |
| `BRAVE_SEARCH_API_KEY` | Backend-only subscription key for Brave Web Search |
| `EXA_API_KEY` | Optional backend key for the [Exa Search API](https://exa.ai/docs/reference/search). With an empty value, searches use the rate-limited Exa MCP service. |
| `SEARXNG_API_TOKEN` | Optional bearer token if required by the configured SearXNG service |
| `SEARCH_TIMEOUT_MS` | Time limit per search-provider request |
| `DOCKER_CLIENT_ORIGIN` | CORS origin allowlist for the Compose frontend (default `http://localhost:3000`) |
| `SEARXNG_URL` | Base URL of the optional SearXNG provider |
| `SEARXNG_SECRET` | Required by the Compose SearXNG container |
| `SEARCH_MAX_RESULTS` | Maximum distinct website hosts per job (default 300) |
| `SEARCH_MAX_QUERIES` | Maximum planned queries per job (default 20) |
| `SEARCH_MAX_PAGES_PER_QUERY` | Maximum results pages per query (default 3) |
| `SEARCH_MAX_REQUESTS` | Maximum provider API calls per job, including retries and lookups (default 60) |
| `SEARCH_MAX_CRAWL_PAGES` | Maximum website page requests per job, including redirects (default 600) |
| `SEARCH_MAX_RETRIES` / `SEARCH_REQUEST_INTERVAL_MS` | Maximum retry count (default 2, set to 0 to disable) and minimum interval between API requests (default 1100 ms) |
| `SEARCH_SYNONYMS_JSON` | Optional JSON map from industry to a list of related search phrases |
| `CRAWL_CONCURRENCY` | Parallel website workers |
| `CRAWL_TIMEOUT_MS` | Per-request timeout |
| `CRAWL_MAX_PAGE_BYTES` | Maximum downloaded page body |
| `CRAWL_MAX_PAGES_PER_DOMAIN` | Maximum scanned pages per website per job (default 5) |
| `CRAWL_MAX_PDF_PAGES` | Maximum text pages processed per PDF (default 8) |
| `CRAWL_DENIED_HOSTS` | Comma-separated domain exclusions, including sites whose terms prohibit this use |
| `CRAWL_DOMAIN_DELAY_MS` | Minimum delay between requests to one hostname |
| `CRAWL_MAX_REDIRECTS` | Redirect limit; every redirect target is revalidated |
| `JOB_MAX_RUNTIME_MS` / `JOB_CONCURRENCY` | Search time limit (default 900000 ms) and background job concurrency (default 2) |

Change runtime configuration by restarting the API. The Settings page shows the current non-secret backend values. Search endpoints and limits are not editable over the public API.

## API

All responses use `{ "success": boolean, "data": ... }` on success and `{ "success": false, "error": { "message": ... } }` on failure.

### `POST /api/search/start`

```json
{
  "category": "Home Care Agencies",
  "country": "USA",
  "state": "Illinois",
  "city": "Belleville",
  "targetEmails": 100,
  "targetBasis": "published",
  "webResearch": true,
  "scanAll": true,
  "expandLocations": true,
  "emailType": "business"
}
```

Category Search accepts any integer `targetEmails` from 1 to 20000. The other search modes accept `50`, `100`, `250`, `500`, or `1000`. Allowed `emailType` values are `all`, `gmail`, and `business` (default in Category Search). The start endpoint returns HTTP 202 and the created job. For targets up to 1,000, Category Search defaults to `verified` and accepts `targetBasis: "published"`. `scanAll: true` continues through available results within configured search and crawl limits.

Targets from 1,001 to 20,000 use bulk search. A request with `category`, `country`, and `targetEmails: 20000` creates one job with 200 batches of up to 100 newly saved addresses. Bulk searches default to public web research and automatic location expansion. Get the combined batch counters under `job.bulk` from `GET /api/search/:id`. The job stops at the published target, reports verified addresses separately, and exposes a partial result if it runs out of sources or the provider pauses. The job-scoped CSV contains the newly saved addresses. SQLite and MongoDB store completed crawl checkpoints. Run one API process for the shared worker pool and set `BULK_SEARCH_WORKERS` to change its crawl concurrency (default 20, maximum 50).

`POST /api/search/:id/continue` resumes the same job and returns HTTP 202 when accepted. The job resource exposes `canResume` for a partial Auto Finder search with work remaining, for bulk searches in a provider cooldown, and for bulk searches with no update for two minutes. A resume during a provider cooldown waits until that cooldown ends. Bulk search resumes from saved result pages and skips completed queries, interrupted provider requests on manual resume, and completed website crawls. Jobs from before query checkpoints use their recorded locations and website checkpoints.

The Finder opens in **Auto Finder**. Enter the category, country, optional state and city, and target, then click **Start bot**. With `webResearch: true` the bot searches the web using variations for company websites, contact pages, local branches, and related industry terms. It also uses applicable places and industry directories. **Expand to more cities and states if needed** (`expandLocations: true`) starts with the requested location and moves to nearby cities in the same state before trying other states in the same country. A search can try up to five additional cities within its overall query, request, crawl, and time budgets. **Scan all available results** continues scanning the current location up to its limits. Completed and partial jobs with saved addresses offer **Download found emails CSV**. Result rows show the source URL, search location, and verification details.

Auto Finder starts with web queries and alternates further web results with directory batches. It prioritizes first-party company sites and contact paths, checks public business contact markup, and runs mailbox checks alongside discovery when the target counts published addresses.

API requests that omit `mode` use Category Search. For Formula Search, send `mode: "formula"`, a `formula` string, `targetEmails`, and optional `country` and `city`. Category and Formula requests accept `strategies` and up to ten `emailDomains` as optional arrays. The Finder exposes presets, a formula builder, domain filters, strategy selection and a provider-specific preview.

**Google Research** builds an editable Google query from an industry and location. **Open Google** opens that query in the browser. Paste text or links you copy into the Finder to extract website URLs and unchecked email addresses. Pasted addresses can be copied or downloaded as CSV from that tab. Choose **Find emails on websites** to scan up to 50 extracted URLs and save the discovered addresses and source links in Search History. This workflow uses the existing website-scan endpoint and requires no Google API credentials.

**Google Maps** searches for businesses and displays their websites when Google returns them. `POST /api/places/search` accepts `query` and an optional `pageToken` from the previous response. The view requests one page at a time, uses Google Maps attribution and keeps results out of Search History and Email Results. Use a Places API (New) key from a billing-enabled project. The business website field is billed under the Text Search Enterprise SKU. [Google Places docs](https://developers.google.com/maps/documentation/places/web-service/text-search) · [Places policies](https://developers.google.com/maps/documentation/places/web-service/policies)

**SerpApi** starts an email search from Google organic results. Set `SERPAPI_FINDER_API_KEY` to configure the dedicated tab. The API accepts the existing Google search payload with `"googleProvider":"serpapi"` on `POST /api/search/start`. The selected provider is saved with the job. Each results page uses a SerpApi request, and the app follows up to ten pages per job. [SerpApi Google Search docs](https://serpapi.com/search-api)

In the Finder, search **Formula presets** by pattern or group, fill the placeholder fields, and click **Apply formula**. Pasting one placeholder pattern into the formula field also opens its fields. The 258 presets cover mailbox and domain filters, company websites, public profiles, directories, PDFs, country suffixes, Boolean groups, dates and wildcards.

For **Google Search**, enter a query and start the job. With an existing Google Custom Search project and engine authorized for this workflow, the app sends the query to the JSON API, follows the returned page cursors, and finds and verifies public emails on the business websites. The job stops at the verified target, the last page Google exposes or a configured request, crawl or time limit. Google closed this API to new customers and plans to discontinue it on January 1, 2027. [Google API availability](https://developers.google.com/custom-search/v1/overview) · [Google pagination limits](https://developers.google.com/custom-search/v1/reference/rest/v1/cse/list)

The Google API request uses `mode: "google"`, `query`, `targetEmails` and optional `emailType` (default `all`). Set `GOOGLE_SEARCH_API_KEY` and `GOOGLE_SEARCH_ENGINE_ID` in the backend `.env` and restart `npm run dev`. The API also supports the separate `mode: "websites"` with a supplied `websiteUrls` array.

```text
logistics in [Mumbai] "gmail.com" -org -edu -gov
"logistics" "Mumbai" ("info@" OR "contact@")
"logistics" "Mumbai" inurl:contact
```

Use brackets or a quoted phrase for locations. Adjacent email domains are alternatives. Explicit `AND` and `OR` preserve the indicated logic, and parentheses control grouping. The domain picker is an additional recipient filter. `-site:example.org` filters source sites. Custom suffix exclusions such as `-org` filter both sources and recipients.

Supported formula operators include `site:`, `-site:`, `inurl:`, `intitle:`, `intext:`, `filetype:`, `before:`, `after:`, wildcard terms and negative keywords. Provider support varies. Brave uses `inbody:` for `intext:`, with URL and date conditions checked on the resulting page. Date constraints need an available publication timestamp. SearXNG support depends on enabled engines. Wikidata requires searchable text and applies supported source or mailbox conditions during processing. [Brave operator reference](https://api-dashboard.search.brave.com/documentation/resources/search-operators)

- `POST /api/search/preview` takes the same search criteria, defaults the target to 100 and returns the normalized query, planned provider queries and capability warnings. It uses no provider requests.
- `POST /api/search/test-query` takes the same criteria and returns a result count and up to five source URLs. Category searches may first try the Overture location query. It creates no job or contact records. For a formula targeting a specific website directly, it shows the chosen website without calling the provider or fetching any pages. The search job applies normal crawl restrictions.
- Provider failures use codes such as `PROVIDER_AUTH`, `PROVIDER_QUOTA`, `PROVIDER_RATE_LIMIT`, `PROVIDER_NETWORK` and `UNSUPPORTED_QUERY`. An empty provider response is a successful test with a zero result count.

### Search jobs and job results

- `GET /api/search/locations?country=India&state=Uttar%20Pradesh` returns state and city suggestions. Cities come from the GeoNames extract already supplied by `all-the-cities`. State names come from the [GeoNames administrative divisions list](https://download.geonames.org/export/dump/admin1CodesASCII.txt), distributed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The local copy keeps the code and name columns.
- `GET /api/search?page=1&limit=20&status=completed&search=dental`
- `GET /api/search/:id`
- `GET /api/search/:id/emails?page=1&limit=100&search=contact&emailType=business`
- `DELETE /api/search/:id` removes a search from history and the dashboard while retaining its saved emails. A running search returns HTTP 409.

Job responses include `execution` with the generated queries, completed queries, search results, website and address counts, domain checks, mailbox verdict totals, duplicates, failed requests, current strategy, remaining budgets and recent logs.

Searches evaluate successive batches until the verified target is reached, a budget is reached or no permitted sources remain. `completed` means the target was reached. `partial` preserves saved results, including unknown and catch-all contacts. Provider failures display the specific reason. Syntax and mail routing alone never set the mailbox status to verified.

### Saved email records

- `GET /api/emails/categories` lists the categories with saved addresses.
- `GET /api/emails?page=1&limit=100&category=Logistics` lists saved addresses with their search categories. The `category` filter is optional and matches category names case-insensitively.
- `GET /api/emails/export?format=csv&verificationStatus=verified` supports `txt` and the optional `search`, `category`, `emailType`, `searchJobId`, and `verificationStatus` filters.
- `POST /api/emails/verify` accepts an `ids` array of up to eight saved email IDs and returns the number checked. The Results screen splits larger selections into batches.
- `DELETE /api/emails/:id`

The global unique index is on `normalizedEmail`. Results include the public `sourceUrl`. Checked addresses include the verification provider, status, detail and timestamp in `verification`. List and export requests accept the optional `verificationStatus` filter. A global email deletion removes that address record and its references.

### Other endpoints

- `GET /api/dashboard/stats`
- `GET /api/settings` reports the active database type and search provider.
- `GET /api/health` returns HTTP 503 if the active database or search provider is unavailable. Check `services.database` and `services.search` for their current status.

## Safety and operating limits

- Only `http:` and `https:` URLs are fetched. Localhost, private/reserved IPs, and hostnames resolving to any private IP are rejected. DNS lookup is pinned to a validated public address, redirects are checked at each hop, and environment proxies are disabled for crawler requests.
- The crawler checks `robots.txt`, follows crawl delays and page opt-outs, and applies page, body size and time limits. It follows permitted same-origin company links and stops at challenges or access restrictions. PDF extraction is bounded and works on embedded text.
- A missing robots file (`404`/`410`) permits crawling. Other robots errors block the origin. The crawler checks recognized same-origin terms links for explicit automation restrictions. Site terms vary and still require operator review. Use `CRAWL_DENIED_HOSTS` for sites whose terms prohibit this use.
- The API process currently runs jobs in memory as background tasks. A process restart can leave a job queued/in-progress; run a single API instance for local usage. Production deployments should add durable queueing, user authentication/authorization, rate limiting, monitoring, and retention controls.
- Local and niche businesses may have limited coverage. The final count depends on the available sources and how many sites publish suitable email addresses.

## Tests and builds

```sh
npm test
npm run build
```

`npm test` runs backend tests without requiring MongoDB or external search services. It exercises success, empty responses, pagination, provider failures, rate limits and quota exhaustion through local fixtures. With the app running, use `postman collection run postman/collections/applogix-search --no-report-events` to replay the formula preview requests.

## Troubleshooting

- **Database unavailable:** verify the API can write to the SQLite file or reach the configured MongoDB URI.
- **Search unavailable:** check internet access and the active search provider in Settings. If using SearXNG, confirm the configured endpoint is reachable and has JSON search enabled.
- **No candidate websites/emails:** check the category and location spelling. Search datasets and public pages vary in coverage.
- **Browser API/CORS errors:** verify the API port and `CLIENT_ORIGIN`; Vite proxies `/api` in development.

## Infrastructure cost

The default setup uses a local SQLite file and the public Wikidata API. A hosted deployment or optional provider may have separate infrastructure costs or usage limits.
#   E m a i l - F i n d e r  
 
