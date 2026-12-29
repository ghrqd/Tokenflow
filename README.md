# Tokenflow

Tokenflow is a Windows dashboard for tracking token usage and estimating API costs for **Codex**, **Claude Code** and **Gemini CLI**. Tokenflow processes usage locally and has no upload or analytics service.

**[Download Tokenflow.exe for Windows x64](https://github.com/lelouch727/Tokenflow/releases/latest/download/Tokenflow.exe)** · [Release notes and checksum](https://github.com/lelouch727/Tokenflow/releases/latest)

Save the portable EXE anywhere and double-click it. The first window may take a few seconds to open while the app extracts its runtime. The build is unsigned, so Windows may display a publisher warning. No installation, Node.js or API key is required.

You can also [build Tokenflow from source](#building-from-source). Tokenflow is available under [GPL-3.0-only](#license).

## Reading the dashboard

- Tokenflow starts in dark mode with a black background. The sun or moon button in the top right changes the theme and saves your choice on this computer.
- **Overview** opens on **Today** with all tools selected. The five timeframe buttons apply to totals, API cost estimates, charts, the breakdown, the activity log and CSV exports. The calendar menu also offers **All time** and a custom date range.
- Dates use local time. **This week** starts on Sunday. **This month** starts on the first, **3 months** includes this month and the preceding two calendar months, and **This year** starts on January 1. Each period includes today.
- **Token activity** and the small charts show a point every 10 minutes for **Today**, every hour for **This week**, every day for **This month**, every week for **3 months**, and every month for **This year**. Weekly totals start on Sunday and include only dates within the selected range. Hover over the activity chart or use the arrow keys to see each interval and its counts.
- In **Token activity**, open **Total tokens** and choose **Est. API cost** to see the estimated USD cost per interval. The graph uses the same rates and cache discounts as the cost card. Gaps indicate usage with no matching rate. A partial estimate includes only priced requests. Select the partial estimate to review rates.
- **Token share** switches between models and tools. When there are more than five groups, the smaller ones appear under Other. See the full sortable table in **Usage breakdown**.
- Select a row to inspect its activity. **Activity** lets you search and export the matching usage records. The CSV from this page can be imported again. The overview export is a summary.
- **Data sources** lists detected local logs, missing metrics, and imported files. The refresh icon updates the data immediately. The app also rescans every minute while visible.

## How totals work

Tokenflow matches the model name to its tool. Codex counts GPT, Codex and o-series models, Claude Code counts Claude models, and Gemini CLI counts Gemini models. Rows with missing, unrecognized or mismatched names are excluded from totals, charts, activity, costs and exports. **Data sources** shows how many rows were skipped. A recognized model without a built-in price still counts toward token usage.

Total tokens equal input plus output. Cache reads are already included in input and reasoning is included in output. Optional cache or reasoning counts can be zero if a log omits them. Claude cache writes are included in input. Repeated Codex counters and archived copies are deduplicated. Distinct agent sessions contribute their own measured usage. Session counts include only records with a session ID.

All figures reflect available local logs and imports. Older or removed logs, other devices, chat websites and provider account activity can be missing. Cache hits can make the totals much higher than the amount of text you typed. Session logs with no usable token counts are shown separately.

## Estimated API cost

Select the **Est. API cost** card or a cost in **Usage breakdown** to see the rates and subtotals. The overview CSV includes estimated USD, pricing notes and unpriced token counts. If a model has no rate, select **Set rates**. The pencil next to a model replaces its pricing tiers with flat rates for that tool and model. Use **Reset rates** to restore its built-in prices. Custom rates persist in `%APPDATA%\Tokenflow\rates.json`.

The estimate applies the standard text API price to each usage record. The app selects the model and context tier using the full input length, then prices uncached input, cache reads, cache writes and output separately. It sums those charges before rounding. The amount is a hypothetical API equivalent. Subscription fees, tool calls, cache storage, specialized service tiers, regional premiums and taxes are excluded. Archived usage is priced with the same rate snapshot as recent usage.

For accurate tier selection, import one request per record and include the model. Daily aggregates can trigger a long-context rate that individual requests would not. Cache reads and writes are counted only where the log supplies them. Absent write durations use the shorter write rate where available. Models without a separate write rate use the regular input price for writes.

The built-in offline rate snapshot was checked on December 27, 2026.

- [OpenAI API pricing](https://developers.openai.com/api/docs/pricing?latest-pricing-expanded=true&site_locale=en) includes cache pricing and per-request context tiers. Supported flagship models switch to long rates above 272,000 input tokens, including cached input.
- [Anthropic API pricing](https://platform.claude.com/docs/en/about-claude/pricing) covers separate five-minute and one-hour cache writes.
- [Gemini API pricing](https://ai.google.dev/gemini-api/docs/pricing) and [Google Cloud pricing](https://cloud.google.com/model-garden/pricing?hl=en_GB) supply supported Google model rates.

## Privacy and local data

The dashboard loads bundled files through a private application protocol. Its sandboxed window blocks network requests, other pages, downloads, and browser permission requests. Only the main dashboard frame can use the limited desktop API. Imports and exports go through Windows file dialogs.

Tokenflow reads the following directories under your Windows user profile.

| Tool | Local files |
| --- | --- |
| Codex | `.codex/sessions` and `.codex/archived_sessions`, including compressed JSONL |
| Claude Code | `.claude/projects` JSONL |
| Gemini CLI | `.gemini/tmp/*/chats` JSON and JSONL |

The app does not modify source logs. It caches Codex token counts, supported models, timestamps and hashed identifiers under `%APPDATA%\Tokenflow\usage-cache`. Each launch checks which logs have changed, skips rereading unchanged logs and drops removed logs from the totals. A missing or unreadable cache is rebuilt automatically. The cache contains no prompts or responses.

Tokenflow skips symbolic links and junctions during log discovery and rejects UNC paths for its file operations. It skips JSONL entries larger than 16 MiB and legacy Gemini JSON files larger than 128 MiB. Usage from skipped logs may be missing.

While Tokenflow is open, it keeps parsed Claude Code and Gemini CLI usage in memory. Refreshes check file metadata, reread changed files and retry failed reads. Closing the app clears this cache. When the same usage records are already in the window, a refresh sends only the updated scan time and source information.

Imported usage and the base filename persist under `%APPDATA%\Tokenflow\imports` as JSON. The dashboard hashes free-form session labels, including when reading old imports. It preserves empty labels and existing 20-character lowercase hexadecimal IDs so exported activity can be reimported. Older saved imports can still contain original labels on disk. Removing an import leaves its source file intact.

**Treat usage files as private.** The app does not encrypt these files. Other programs with access to your Windows profile can read them. Activity CSVs reveal timestamps, tools, models, counts and stable session identifiers. Use the overview export for totals without session IDs. Cloud sync, mapped drives and backups can copy files independently of Tokenflow. Choose a local, unsynced folder for private exports.

## Importing usage

Choose **Import data**. Download the CSV template or use a JSON array of records. Files may be up to 32 MB. Each row needs `timestamp`, `tool`, `model`, `input` and `output`. The preview shows how many rows match the supported tools and models and how many will be skipped.

```csv
timestamp,tool,model,input,output,cached,reasoning,session
2026-06-01T12:30:00Z,Codex,gpt-5.4,1000,250,300,50,a1
2026-06-01T12:31:00Z,Claude Code,claude-sonnet-4-5,800,180,100,0,b2
2026-06-01T12:32:00Z,Gemini CLI,gemini-2.5-flash,500,90,200,20,c3
```

Use ISO timestamps with a time zone or local dates in YYYY-MM-DD form. All token counts must be nonnegative whole numbers. The optional `cacheWrite` column gives total writes included in input. The optional `cacheWrite1h` column gives the one-hour subset of those writes. The `cached` column gives cache reads included in input.

Check the preview before importing. Exact matches between files count once. Intentionally repeated rows within the same file retain their multiplicity. Changes to the timestamp, tool, model, counts, or session ID can prevent a match. Avoid importing overlapping daily summaries and individual events from the same source.

## Building from source

Use Node.js 24.12+ and npm on Windows x64.

```powershell
npm ci
npm test
npm run test:desktop
npm start
npm run dist
```

The portable executable is generated at `release/Tokenflow.exe`. After successful packaging, `npm run dist` creates or updates the current user's **Tokenflow** desktop shortcut and verifies its target. The shortcut opens `release/win-unpacked/Tokenflow.exe` for faster startup. Keep that folder together. Run `npm run shortcut` to restore the shortcut without rebuilding.

Run `node build/make-icon.mjs` after editing the SVG mark. The build includes third-party notices for the fonts, icons and other bundled dependencies.

The desktop check uses synthetic usage in a temporary profile. The Windows build verifies the packaged file list, contents and Electron security settings before updating the shortcut. Share the portable EXE with its corresponding source. Keep development folders, diagnostic logs and shortcuts private because they can contain local paths.

## License

Tokenflow, including releases v1.1.6 and v1.1.7, is licensed under the [GNU General Public License, version 3 only](LICENSE) (`GPL-3.0-only`). You may use, modify and redistribute it under those terms. If you distribute a modified version, you must keep it under GPLv3 and provide the corresponding source code as the license requires.

Tokenflow comes without warranty. Third-party components retain their own licenses.
