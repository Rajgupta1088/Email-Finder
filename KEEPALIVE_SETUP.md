# Auto Keep-Alive

GitHub Actions schedules public HTTPS checks outside the Email Finder process. The workflow reads a repository variable and can run during a Render cold start. The Super Admin dashboard manages targets and settings in the existing database. It stores one row per check attempt and displays scheduler activity only after an authenticated report arrives.

## Deploy to the existing Render service

1. Publish the changes to `main`, the branch linked to the existing **Email-Finder-1** Render service and the default branch that owns the GitHub schedule. The checked-in Blueprint uses a different branch.
2. Keep the existing Node version, build command, start command, and MongoDB connection. Set the service's health check path to `/health`. If the service does not auto-deploy, use **Manual Deploy → Deploy latest commit**.
3. Verify the live endpoint. The response must be HTTP 200 with JSON containing `status: "ok"`, `service: "email-finder"`, and a UTC ISO timestamp. `GET /api/health` remains available for diagnosing the search provider and database.

```sh
curl -i --max-time 30 https://email-finder-1-7c4s.onrender.com/health
```

## Configure GitHub Actions

Under **Settings → Secrets and variables → Actions** in the existing repository, configure:

| Type | Name | Value |
| --- | --- | --- |
| Secret, optional | `KEEPALIVE_SECRET` | Shared-secret alternative to GitHub workflow identity. For deployments using this option, set the same random value of at least 32 characters in Render and GitHub. |
| Variable | `KEEPALIVE_CONFIG` | The JSON exported by **Auto Keep-Alive → Copy configuration**, or written by **Publish to GitHub**. It contains public URLs and monitoring settings. |
| Variable | `KEEPALIVE_SCHEDULER_ENABLED` | Set to `true` after a successful manual run and a review of your account's Actions allowance. An absent value lets you test manually while scheduled jobs are skipped. |
| Variable, optional | `KEEPALIVE_VARIABLE_NAME` | The alternate configuration variable name if Render has a custom `GITHUB_VARIABLE_NAME`. Omit both to use `KEEPALIVE_CONFIG`. |

At first startup the existing Render deployment seeds this target. Other installations start with an empty list. This JSON represents the standard configuration:

```json
{
  "enabled": true,
  "requestTimeoutMs": 20000,
  "retryCount": 2,
  "retryBaseMs": 30000,
  "targets": [
    {
      "url": "https://email-finder-1-7c4s.onrender.com/health",
      "intervalMinutes": 10
    }
  ]
}
```

In **Actions → Render keep-alive → Run workflow**, select `main`. The manual run checks every enabled target immediately. Check the job log for one successful probe and a dashboard receipt. In **Auto Keep-Alive**, refresh **Monitoring history** and check for a GitHub Actions result and a recent **Last GitHub report**. Once the schedule is enabled, verify a real `schedule` run and an additional dashboard result.

On the live service, GitHub signs a short-lived OpenID Connect token for each reporting run. Render verifies the token's signature, destination, repository ID, workflow, branch and run identity. The existing production deployment requires no repository secret to receive reports. The runner sends reporting credentials only to the fixed production callback. [GitHub OpenID Connect](https://docs.github.com/en/actions/reference/security/oidc)

## Manage and synchronize configuration

- Sign in as Super Admin and open **Auto Keep-Alive → Add URL**. Targets must be public HTTPS URLs on port 443 with no credentials, query strings, or fragments. There can be up to ten targets. Use the default interval or select 10, 20, 30, or 60 minutes. **Test Now** performs one immediate check, including on disabled targets.
- Use **Publish to GitHub** when the optional Render variables below are configured. The API validates destinations, updates or creates the GitHub variable, and records the time GitHub accepted it. **Copy configuration** works without a GitHub token. Paste it into the repository variable and verify a manual run. A matching authenticated report confirms the manual configuration. GitHub Actions reads the variable for each new run. Runs already queued or executing can finish using an older value.
- Use **Monitoring history** to filter by status and date, or page through the last 30 days. Dates are interpreted in the browser's local timezone, and reports store UTC. The totals count attempts, including failures followed by a successful retry.
- To pause all scheduled checks, set the repository variable `KEEPALIVE_SCHEDULER_ENABLED` to `false`. Disable monitoring in the dashboard and publish or copy the resulting configuration if manual dispatch should also stop checking targets. Cancel an active run separately if it must stop immediately. An individual target's Enable, Disable, Edit and Delete actions take effect on GitHub after the resulting configuration is published or copied. A disabled configuration produces no callback, so a manual publication of it can be verified in the GitHub log.

### Render environment variables

| Name | Purpose |
| --- | --- |
| `KEEPALIVE_SECRET` | Optional shared secret for the write-only report endpoint. The existing Render service uses GitHub workflow identity by default. |
| `GITHUB_TOKEN` | Optional fine-grained personal access token restricted to this repository with **Variables: Read and write**. GitHub requires repository collaborator access. Store the token only in Render. |
| `GITHUB_OWNER` | Optional GitHub publishing setting. Use `Rajgupta1088` for this deployment. |
| `GITHUB_REPOSITORY` | Optional GitHub publishing setting. Use `Email-Finder`. |
| `GITHUB_VARIABLE_NAME` | Optional server-side override for `KEEPALIVE_CONFIG`. Use a `KEEPALIVE_` prefixed name and set the GitHub selector variable to the same name. |

The workflow has `contents: read` for checkout and `id-token: write` to request its own short-lived identity. The optional token for publishing repository variables lives only in Render. [GitHub Actions variables API](https://docs.github.com/en/rest/actions/variables#create-a-repository-variable)

## Behavior and operational limits

The six cron entries identify the scheduled slots at 07, 17, 27, 37, 47 and 57 minutes past each UTC hour. Longer intervals use a subset of these slots. GitHub can delay or drop triggers, and its concurrency group prevents overlap even when a manual run is queued. It can replace a pending run with a newer one. The runner checks up to five targets concurrently and retries failures up to twice, after 30 and 60 seconds by default. Request timeout and the first retry delay are configurable from 1 to 30 seconds. DNS is resolved and checked for each attempt, the checked address is pinned for HTTPS, and redirects are declined. Public targets generally require a 2xx status. The built-in Render target also requires the expected liveness JSON. [Scheduled events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule) · [Workflow concurrency](https://docs.github.com/en/actions/concepts/workflows-and-actions/concurrency)

Render Free spins down after 15 minutes without qualifying traffic and can take about a minute to wake. Free instance hours are limited to 750 per month across the workspace. This cadence can reduce inactivity-related cold starts. GitHub scheduling delays, Render restarts and workspace limits can still interrupt availability. [Render Free limits](https://render.com/docs/free)

This repository is private. At the listed `ubuntu-slim` rate of $0.002 per rounded job minute, a 31-day month at ten-minute intervals uses about $8.93 of included compute if each job stays within one minute. GitHub Free includes $12 per month at the time of verification. Retries, manual runs, and other workloads share the allowance and can increase costs. Check billing limits before enabling the schedule. Cloudflare Workers Cron Triggers and UptimeRobot's free HTTP checks were evaluated. GitHub Actions was selected because it runs the repository's validated probe and forwards per-attempt history without another deployment. [GitHub runner pricing](https://docs.github.com/en/billing/reference/actions-runner-pricing) · [Included compute](https://docs.github.com/en/billing/reference/product-usage-included) · [Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/) · [UptimeRobot Free](https://uptimerobot.com/free-uptime-monitoring/)

## Troubleshoot

| Symptom | Check |
| --- | --- |
| Live `/health` returns HTML | Check the deployed commit and Render build logs. The workflow rejects HTML for the Email Finder health URL. |
| No scheduled workflow runs | Check that the workflow exists on `main`, Actions are enabled, the repository variables are set, and the account has compute remaining. Check GitHub run history for delays or skipped jobs. |
| A request failed or timed out | Review the logged attempt number, HTTP status and duration. Check DNS, TLS, the endpoint path, the Render events page and the timeout. Use **Test Now** to compare a server-side probe with the independent workflow result. |
| A job ran but its history is missing | Verify the workflow ran on `main`, check that the target URL is saved in the dashboard, and review the callback status in the run log. If using a shared secret, compare the values on both services. If the API remains unavailable across bounded report retries, those attempts remain in GitHub logs. Rerunning starts a new check. |
| Dashboard publishing failed | Check the Render owner, repository and variable name, the token's expiration and repository permissions. Use the manual copy workflow while resolving access. |

## API and storage

Management is restricted to the existing Super Admin session. Writes use the existing `X-Finder-Request` header. Responses wrap results in `{ "success": true, "data": ... }` except for public liveness and the 204 delete response.

| Method | Route | Result |
| --- | --- | --- |
| GET | `/health` | Lightweight public liveness. |
| GET | `/api/keepalive/status` | Totals, target health, settings and GitHub synchronization state. |
| GET / POST | `/api/keepalive/targets` | List targets or create one. |
| PATCH / DELETE | `/api/keepalive/targets/:id` | Edit, enable, disable or delete one target. |
| POST | `/api/keepalive/test/:id` | Run one check and store the attempt. |
| GET | `/api/keepalive/history` | Filter by `status`, ISO UTC `from` and exclusive `to`, or paginate with `page` and `limit`. |
| GET / PATCH | `/api/keepalive/settings` | Read or update scheduling defaults. |
| POST | `/api/keepalive/sync` | Publish the current configuration to GitHub. |
| POST | `/api/keepalive/report` | Accept authenticated attempt batches from GitHub, idempotent by run, rerun, URL and attempt number. |

MongoDB uses `keepaliveconfigurations` and `keepalivehistories` with the existing Mongoose connection. Local SQLite uses `keepalive_configuration` and `keepalive_history` in the existing database. A revision check keeps concurrent configuration edits and URL uniqueness consistent. Indexed UTC timestamps support history paging and filtering. MongoDB TTL removes records after 30 days. SQLite hides expired rows from reads and prunes them on writes.
