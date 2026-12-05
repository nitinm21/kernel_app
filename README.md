# Registry Sweep

Registry Sweep searches one business name on the official business registry of every U.S. state. An AI agent does each search in its own [Kernel](https://www.kernel.sh) cloud browser, five browsers at a time. A map shows what happened in each state, and every verdict has screenshots behind it.

The project answers one question: can an agent reach the websites it needs? State registries are a real workload for companies that verify businesses. They are also a hard test, because each state runs a different site with different protection.

## What the first full sweep found

One search for "Walmart" per registry, on December 2, 2026.

| Result | Registries |
| --- | --- |
| Left out, because the terms of use forbid automated access | 11 of 50 |
| Searched | 39 |
| Reached with a default Kernel browser | 19 of 39 |
| Also reached on a retry with Kernel stealth mode | 14 more, for 33 of 39 |
| Still stopped by a CAPTCHA after the retry | 3 (Alaska, South Dakota, Vermont) |
| Refused outright by the stealth browser | 2 (Kansas, Ohio) |
| Site error | 1 (Wyoming, where the search request returned HTTP 502) |

Three things stand out.

- Access is a policy problem before it is a technical one. Eleven registries forbid automation in their terms, whatever the browser can do.
- Stealth mode took the reach rate from 49% to 85% of the searched registries.
- Stealth mode made two registries worse. Kansas and Ohio showed the default browser a CAPTCHA, and refused the stealth browser, which connects through a proxy, with a 403.

One search per registry is a small sample. Results changed between runs on the same day, so read these numbers as a snapshot and not as a rate. A second sweep on December 4, for the name "kernel", reached 36 of 39 after the stealth retry.

## Run it

You need Node.js 22 or later, a Kernel API key, and an OpenAI API key. The Kernel free plan is enough.

1. Create a file named `.env` in the project folder:

   ```bash
   KERNEL_API_KEY=your-kernel-key
   OPENAI_API_KEY=your-openai-key
   ```

2. Install the packages:

   ```bash
   npm install
   ```

3. Start the app:

   ```bash
   npm run dev
   ```

4. Open http://localhost:3000.

A full sweep takes about 3 minutes. It uses about 13 minutes of Kernel browser time (about $0.10) and about 350,000 model tokens.

## Use it

1. Type a business name and select **Search 39 registries**. The map fills in while the live browsers show in the right column.
2. Select a state to see its evidence: the screenshots, the steps the agent took, the judge's probabilities, and the rules the registry publishes.
3. Select **Retry all with stealth** to run the stopped states again with Kernel stealth mode. A ring on the map marks each state that the retry reached.
4. Select **Replay** to play a finished sweep again without any browser cost. Use this for screen recordings.

### Take over a browser

Some registries ask for a person. You can take the live browser, do what the site asks, and give it back.

1. Select a state that ended as CAPTCHA or Blocked, then select **Take over**. A large live browser opens and the agent drives to the wall.
2. When the label changes to **Your turn**, the browser accepts your mouse and keyboard. Click inside it and do what the site asks.
3. Select **Hand back to the agent**. The agent reads the page as you left it and finishes the search.
4. If you want to stop, select **End the run here**. The judge reads the page as it is.

You can also take a browser while the agent works. Open any live browser tile and select **Take control**. The agent pauses after its current step.

A pink dot on the map marks each state that a person helped to reach. If you hold a browser for 6 minutes, the run ends by itself, so a forgotten browser does not use your credit. On the hosted app the limit is shorter, and the takeover screen shows it.

## Host it on Vercel

The same code runs on Vercel with a different engine underneath. On your machine, one server process holds the sweep in memory and writes evidence to `data/`. A Vercel function has no lasting memory or disk, and it stops after 300 seconds. So the hosted engine in `src/lib/hosted.ts` works in this way:

- The sweep, its queue, and its screenshots live in an Upstash Redis store.
- Each state is searched by its own function call to `/api/work`. When the call finishes a state, it starts the call for the next state. Five calls run at a time, one for each Kernel browser slot.
- A takeover or a stop is a key in the store. The function that drives the browser reads it once a second.

To set it up:

1. Link the project and add a Redis store. The command also adds the store keys to the project:

   ```bash
   vercel link
   vercel integration add upstash/upstash-kv --plan free
   ```

2. Add `KERNEL_API_KEY`, `OPENAI_API_KEY`, and `ACCESS_CODE` to the production environment with `vercel env add`.
3. Push to the connected GitHub repository, or run `vercel deploy --prod`.

Each live search spends your Kernel and OpenAI credit, and a takeover gives the visitor a real remote browser. The hosted app has two guards for this:

| Variable | Default | What it does |
| --- | --- | --- |
| `ACCESS_CODE` | not set | If you set it, only a visitor who opens the invite link `https://your-app/?k=<code>` can run searches and take over browsers. Every other visitor can look at and replay the stored sweeps. If you do not set it, anyone can run searches |
| `DAILY_RUN_LIMIT` | 120 | The most state searches that the app starts in one day (UTC). A full sweep is 39 |
| `SWEEP_TTL_DAYS` | 3 | A sweep that a visitor starts is deleted after this many days |

A sweep that you publish does not expire, and the hosted app shows it first. Publish a finished sweep from your machine with this command, where `.env.local` comes from `vercel env pull .env.local`:

```bash
node --env-file=.env.local --import tsx scripts/publish-sweep.mts <sweep-id>
```

Add `--remove` before the id to delete a published sweep. To try the hosted engine on your machine, start the app with `SWEEP_STORE=redis` set.

## How it works

| Part | File | What it does |
| --- | --- | --- |
| Registry list | `src/data/registries.json` | The search page of each state, its terms of use finding with a quote, and its robots.txt finding |
| Agent | `src/lib/agent.ts` | Reads the page as an accessibility snapshot and picks one action per turn. If it sees results or a wall, it stops |
| Page tools | `src/lib/pageTools.ts` | The code that runs inside the Kernel browser through the Playwright execution API |
| Judge | `src/lib/judge.ts` | Sends the final screenshot and the page facts to the OpenAI Decisions API, which returns probabilities for each outcome |
| Verdict rule | `src/lib/verdict.ts` | Combines the agent's report with the judge's probabilities |
| Sweep manager | `src/lib/sweeps.ts` | Runs five states at a time, stores results under `data/sweeps`, and handles retries and takeovers |
| Hosted engine | `src/lib/hosted.ts` | Does the same work on Vercel, with Redis for storage and one function call per state |
| Access rule | `src/lib/access.ts` | Decides who can start browsers on the hosted app |
| Interface | `src/components` | The map, the state panel, the live browser tiles, and the takeover screen |

The agent follows the pattern Kernel recommends: Playwright execution with element references from an accessibility snapshot. No Playwright or Chromium runs on your machine.

Each step also records what the page hides. The tool notes the status of every main document, each background request that failed, and each page script the site refused. This is how Wyoming's failure became visible: the page showed nothing, and its search request had returned HTTP 502.

### Outcomes

| Outcome | Meaning |
| --- | --- |
| Found | The results list shows the business |
| No match | The search ran and the registry has no such name |
| CAPTCHA | A human-verification step stopped the search |
| Blocked | The site refused the visit, or refused the page's own scripts |
| Login or fee | The search needs an account or a payment |
| Site error | The registry was down or broken |
| Agent error | The site worked and the agent did not finish |
| Excluded by terms | The registry's terms forbid automated use, so the sweep does not search it |

## Rules the sweep follows

- It runs one public name search per registry per sweep.
- It does not search a registry whose terms of use forbid automated access. The map shows the quoted rule for each of these.
- The agent does not log in, create accounts, pay, or attempt a CAPTCHA puzzle. In stealth mode, Kernel's own managed solver can clear a challenge. In a takeover, a person passes it.
- Read the current terms of a registry before you rely on its entry in `src/data/registries.json`. The findings are from December 2, 2026.

## Limits

- On Vercel's Hobby plan a function stops after 300 seconds. One state search fits in that time, and a person can hold a hosted browser for about 2 to 3 minutes per turn.
- The hosted app runs one sweep at a time, because the Kernel free plan allows 5 browsers.
- The judge sees only the final page. A page that looks normal and hides a failure can mislead it, which is why the verdict rule also uses the agent's report.
- Nebraska's listed search page was due to retire on December 3, 2026.

## Commands

| Command | Use |
| --- | --- |
| `npm run dev` | Start the app |
| `npm run test:static` | Find type errors, lint errors, and syntax errors in the in-browser step code |
| `npm run state -- FL "Walmart" stealth` | Run one state from the terminal and print the verdict |
