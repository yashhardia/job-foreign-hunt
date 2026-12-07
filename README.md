# GlobalHunt AI: Foreign Job Finder and Match Engine

GlobalHunt AI is a single-page web app for finding, scoring and tracking international software engineering jobs. It searches job sources through the **Firecrawl** and **Apify** APIs, scores each job against a candidate profile with a weighted match engine (skills, visa/relocation, experience, location), and tracks applications on a kanban board.

> **Status:** personal project, written in plain JavaScript (React 18, Node.js). There is no TypeScript and no GraphQL. The match engine and the local server have automated tests (`npm test`). See [Known limitations](#known-limitations) and [Planned improvements](#planned-improvements).

## Features

- **Job search with Firecrawl.** Calls the Firecrawl search endpoint and turns the raw JSON response into individual job listings.
- **Job scraping with Apify.** Runs an Apify Actor (a public LinkedIn jobs scraper) and maps the dataset items to job cards.
- **Scrape-by-URL tab.** Paste a job posting URL to extract it.
- **Curly search proxy.** `POST /api/curly-search` on the local server validates the request and forwards the query to either the Apify Actor `curly/simple-serp-api` (when an Apify token is supplied) or the Curly web-search endpoint. If the upstream call fails or does not return JSON, the proxy returns an error (HTTP 502); it never substitutes sample data. `curly-search.html` is a small page for trying it out and shows the server's response as it is.
- **Match engine.** Scores each job from 0 to 100 against the active profile (details below).
- **Multiple candidate profiles.** Switch profiles from the header; all match scores are recalculated.
- **Paste-to-profile.** Paste resume text and the app extracts skills, experience and target roles into a new profile. This is text and keyword extraction, not file upload or OCR.
- **Application tracker.** Kanban board with four stages: Saved, Applied, Interviewing, Offer. Per-job notes are kept in the browser.
- **Demo mode.** Ships with sample postings from several countries, plus remote roles, so the app works without API keys.

## Match scoring

Implemented in `src/services/matchEngine.js` and mirrored in `index.html`.

| Factor | Weight | How it is scored |
|---|---|---|
| Skills | 45% | Share of the job's required skills found in the profile. If the job lists none, common technology keywords are extracted from the description. |
| Visa / relocation | 25% | Full score if the candidate needs no visa, or the job offers sponsorship or relocation. High for remote roles, low if a visa is needed and none is offered. |
| Experience | 15% | Full score if years of experience meet the minimum, with stepped reductions below it. |
| Location | 15% | Whether the job's country is in the candidate's preferred countries, or remote. |

| Score | Label |
|---|---|
| 90 to 100 | Apply Immediately |
| 80 to 89 | Apply |
| 70 to 79 | Consider |
| Below 70 | Low Match |

The scoring is rule-based string matching. It does not use a language model.

## Tech stack

- **Frontend:** React 18, Tailwind CSS, lucide-react icons
- **Server:** Node.js built-in `http`, `https`, `fs` modules (no framework)
- **APIs:** Firecrawl (`/v1/search`), Apify Actors, Curly web search
- **Storage:** browser `localStorage` (profiles, tracker, notes, API keys); no database

## Project structure

```text
job-foreign-hunt/
├── index.html           # The app that actually runs: React 18 (CDN), Babel standalone and Tailwind (CDN)
├── curly-search.html    # Curly search API tester page
├── server.js            # Local static file server plus the /api/curly-search proxy (127.0.0.1 only)
├── tests/               # node:test suites for the server and the match engine
├── package.json         # Scripts: dev / start / serve run server.js; test runs the suites
├── vite.config.js       # Vite config for a modular build (not wired into package.json yet)
├── src/
│   ├── App.jsx          # Modular copy of the app: state and layout
│   ├── components/      # Navbar, JobCard, JobDetailModal, ProfileForm, TrackerBoard, ...
│   └── services/        # firecrawlService, apifyService, matchEngine, mockJobs
└── README.md
```

`npm run dev` starts `server.js`, which serves `index.html`. The `src/` tree is the same app split into modules for a Vite build; Vite and its React plugin are not yet listed in `package.json`.

## Getting started

Requires Node.js.

```bash
git clone https://github.com/yashhardia/job-foreign-hunt.git
cd job-foreign-hunt
npm install
npm run dev
```

Then open:

- Main app: http://localhost:3000
- Curly API tester: http://localhost:3000/curly-search.html

The server listens on `127.0.0.1` only. Set the `PORT` environment variable to use a different port.

### Tests

```bash
npm test
```

Uses the built-in Node test runner, so there are no extra dependencies. Node 20.19+ or 22.7+ is needed because the match-engine tests import an ES module from a package without `"type": "module"`. The server tests stub the Firecrawl/Apify/Curly calls, so they run offline.

### API keys

Keys are optional; without them the app runs in demo mode.

- Enter your Firecrawl and Apify keys in the in-app key dialog. They are stored in your browser's `localStorage` and sent only to the Firecrawl and Apify APIs (and, for the Curly proxy, through your local server).
- Alternatively, set `APIFY_API_TOKEN` as an environment variable for the server's `/api/curly-search` route.
- Never commit keys. `.env` files are already in `.gitignore`.

## Known limitations

- Plain JavaScript only, with no type checking.
- `index.html` and `src/` duplicate the same logic (including the match engine, which the tests cover only in its `src/` copy), so changes must be made twice until the Vite build is wired up.
- The server is built for local development: it serves only `index.html`, `curly-search.html` and `src/`, listens on localhost, limits request size and allows cross-origin requests only from its own origin, but it has no authentication or rate limiting and should not be exposed to a network.
- API keys live in `localStorage`, which is acceptable for a local tool but not for a hosted deployment.
- The match engine is keyword-based, so synonyms and context are not understood.
- The Firecrawl and Apify service modules in `src/services/` (and their copies in `index.html`) have no tests yet.

## Planned improvements

- Migrate to TypeScript and a single Vite-based source tree, so `index.html` no longer duplicates `src/`
- Tests for the Firecrawl and Apify response parsers
- Persist data on the server instead of the browser
