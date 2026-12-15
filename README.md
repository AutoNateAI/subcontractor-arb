# Subcontractor Arb

A self-hosted screener for companies that win U.S. federal technology prime contracts. Browse ten calendar years of awards, filter by individual contract obligations with no minimum, and review the award descriptions and agencies behind each company.

**New companies** finds vendors whose reported business start and qualifying award fell in the same calendar year. The company page links to the original award and SAM registration. Award descriptions and PSCs also power a work filter for engineering, purchases or licensing, and records that need review.

| NAICS | Industry | Priority |
| --- | --- | --- |
| 541511 | Custom programming | Highest |
| 541512 | Computer systems design | Highest |
| 541519 | Other computer services | High |
| 541715 | Scientific and engineering R&D | High |
| 518210 | Data processing and infrastructure | High |
| 541513 | Computer facilities management | Medium |
| 513210 | Software publishers | Medium |

## Run locally

Requires Node.js 22.9 or later, a running PostgreSQL 14+ server, and `unzip` on the command path. Create a dedicated database and use a PostgreSQL role that owns it. The commands below assume local PostgreSQL authentication is already configured.

```sh
git clone https://github.com/AutoNateAI/subcontractor-arb.git
cd subcontractor-arb
npm ci
createdb subcontractor_arb
cp .env.example .env
npm run migrate
npm start
```

Open [the dashboard](http://127.0.0.1:4178). Set PostgreSQL connection details in `.env` using `DATABASE_URL` or the standard `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, and `PGPASSWORD` variables. Set `PGHOST=/tmp` for the usual Homebrew socket setup.

Run the initial imports from a second terminal. Both can run while the dashboard is serving.

```sh
npm run sync
npm run sync:sam
```

The first award backfill generates one nationwide download per calendar year, starting with the most recent years and processing up to three at a time. Data becomes available after each year commits. The coverage menu lists the years imported and the latest SAM snapshot. Downloads can take several minutes per year. Rerun the command to resume pending exports and skip completed periods. The current year sync updates through the present date, and future runs add each new calendar year. The sync also refreshes the preceding year weekly for its first 120 days and once after that window to catch late reports. Refresh older years explicitly to pick up revised obligations and records.

```sh
npm run sync -- --year 2025 --refresh
npm run sync:sam -- /path/to/SAM_PUBLIC_UTF-8_MONTHLY_V2_20261206.ZIP
```

SAM import uses the public monthly distribution. The website’s public file interface can change. Download an extract manually from SAM Data Services and pass the original ZIP or `.dat` filename if needed. Setting `SAM_API_KEY` routes the file download through the documented public Extracts API. [SAM public data files](https://sam.gov/data-services/Entity%20Registration/Public%20V2) · [GSA Extracts API](https://open.gsa.gov/api/sam-entity-extracts-api/)

To add independently verified formation records, supply a CSV with columns `uei,formation_date,registry_url` using an ISO date and the state filing’s HTTPS URL. Registry dates take precedence when both exist.

```sh
npm run import:formation -- /path/to/formations.csv
```

## Private access from another device

Leave `HOST=127.0.0.1` and use Tailscale Serve on the host. These commands use HTTPS port 8443 and app port 4178. Open the URL printed by Tailscale from a device on the same tailnet. Access follows your tailnet policy. The dashboard assumes the network boundary provides authentication.

```sh
tailscale serve status
tailscale serve --bg --https=8443 http://127.0.0.1:4178
```

On macOS, after configuring the database and installing dependencies, install the login agents. Stop any foreground copy of the app before installing. The app starts at login and restarts on exit. The refresh agent runs at 4:30 a.m. local time each day. For access away from the Mac, keep the host awake, signed in, and connected to Tailscale. Logs are under `var/log/`.

```sh
./scripts/install-macos.sh
```

See the [Tailscale Serve documentation](https://tailscale.com/docs/reference/tailscale-cli/serve) for other operating systems and tailnet setup.

## How the screener reads the data

- **Award year** uses the original USAspending base action date. The window is the current calendar year and the previous nine. The importer reads contract award summaries for orders, purchase orders and definitive contracts. Its financial field is lifetime net obligation on each matching award. The minimum and maximum filters apply to individual awards, and the company table sums the matching records. Potential award value appears separately on the contract detail page. [USAspending download API](https://api.usaspending.gov/docs/endpoints) · [USAspending analyst guide](https://www.usaspending.gov/federal-spending-guide)
- **NAICS** uses the code reported on each award. Software Publishers includes historical code 511210 under the 513210 filter, with the source code shown in award details. Older 541712 records require separate review because that code split into multiple industries. [Census NAICS concordances](https://www.census.gov/naics/concordances/concordances.html)
- **Company identity** joins SAM records by UEI. Older award records may only have a DUNS number or a recipient name. Those records are grouped by DUNS where available, then by reported name and location. A company can appear under multiple historical identifiers.
- **Company age** uses a state-registry record when one has been supplied, then SAM’s reported business start date. Initial SAM registration appears separately. The public monthly extract includes active registrants and those expired within six months. Historical winners may have unknown dates. A dated filter also requires the award to follow the company’s start date. [GSA public extract coverage](https://open.gsa.gov/api/sam-entity-extracts-api/)
- **Work signals** are rule-based screening aids. Check the linked award for scope and subcontracting potential. The performance-end filter uses the reported date and can include records whose status has otherwise changed.

## Structure

- `migrations/` defines the award, company enrichment, and import coverage tables.
- `src/import/` downloads and streams source records into PostgreSQL. Each award year or SAM snapshot is committed as a unit.
- `src/web/` validates filters, queries PostgreSQL, and serves the dashboard and company records.
- `views/` and `public/` contain the responsive interface.
- `scripts/` contains the macOS login and refresh setup.

Run `npm test` for the ingestion and filter regression checks. [MIT license](LICENSE).
