# gladlog user guide

**English** · [Chinese](user-guide.zh-CN.md)

## Install and first-time setup

1. Download and install from [Releases](https://github.com/mingjianliu/gladlog/releases) (Windows x64 / macOS; on macOS, if the first launch is blocked, right-click → Open).
2. On launch, follow the wizard to **Select WoW folder** — the app locates `Logs/WoWCombatLog*.txt` automatically and starts watching it live.
3. **Turn on combat logging in-game**: type `/combatlog` before you enter the arena (or let an addon do it), and tick **Advanced Combat Logging** under System Settings → Network. Without advanced logging there are no coordinates and no HP samples — the replay, the death recap, and positioning analysis all depend on them.
4. Play an arena match (3v3 / 2v2 / Solo Shuffle). When it ends, the report shows up in the list on the left by itself.

**Importing historical logs**: use **Import historical logs…** on the settings page or in the first-run wizard → select as many old `WoWCombatLog*.txt` files as you like → they are parsed into the library automatically. Re-importing is safe; matches are deduplicated.

On Mac, drag gladlog into Applications on first install. In **Settings → About → Check for updates**, review the new version and choose **Install Update**. The updater verifies the download with gladlog’s release key and offers to restart. Older Mac builds require one manual upgrade to a version with this button.

## Language

gladlog runs in Chinese or English, and one setting decides which.

- **Choosing it**: the Windows installer asks for a language and the app starts in it. Otherwise — on macOS, or when the app updates itself automatically from a version that had no language setting — the app asks once at first launch (the choice your system language suggests is highlighted). Upgrading from an older version asks once too: the old "Coach reply language" setting is not carried over.
- **Changing it**: **Language** sits at the very top of the settings page. A click takes effect at once; no restart.
- **What follows it**: the whole interface, error messages and dialogs, and the AI's replies (structured analysis, window analysis, Ask the coach). In English, spell names logged by a Chinese game client are shown under their official English names; a spell the English table doesn't know keeps the name from the log.
- **What doesn't**: the match data the AI reads is always in English, whatever the language — so switching never changes what the model is told about the match. In Chinese, some short analysis phrases inside the report's sentences are still in English for now (tracked as a GitHub issue). Player names stay as they are.
- **AI results from the other language**: results are cached per language. A result generated in the other language is still shown, with a label ("Analyzed in Chinese" in English, "英文分析" in Chinese); a match's analysis card also offers a **Re-analyze in English** (or 用中文重新分析) button, which runs a fresh analysis in the current language. On the statistics page, notebook entries and learned rules from the other language carry the label only, with no button. Conversations with the coach are listed whatever their language; going on with one answers in the current language.

## Match list

Each row shows the win/loss, the arena name, the duration, the average team rating, and the spec icons for both teams. The filter bar at the top filters by win/loss, bracket, and spec (matching either team).

> If matches saved by an older version are missing composition icons: Developer view → **Rebuild match index** backfills them in one pass.

## Match report view

- **Meter card**: four modes — damage / healing / damage taken / **stats**. The stats table is one row of hard numbers per player (interrupts cast and interrupts suffered, seconds under crowd control and the percentage of the match that represents, dispels, buffs stolen). Click a row to expand the individual events; each one has a "▶" that jumps the replay to that moment.
- **HP curves**: the whole team's health over time. Shaded bands mark **kill attempts** (gold) and windows where **the enemy had no major defensive up and nobody pressured them** (grey-red); click a band to jump straight into the replay.
- **Death recap**: click a death triangle on the curve → the stream of damage taken, healing received, crowd control, and self-cast defensives from the 10 seconds before the death, plus "defensives you had available at the time of death and did not use" and "externals your teammates could have given you and didn't". "Replay this moment" lands 8 seconds before the death.
- Clicking a name in the meter hides or shows that player's curve.

**Round review → Action windows**. Choose a crisis or death window, then a player and ability. Inspect the sample time, cooldown, resource, control and range checks, and any round-relative log lines. Use replay to jump to the relevant moment. The app reads the original log on demand. In Solo Shuffle it uses only the selected round and never substitutes a different round for a missing one.

An observation can come from a recorded effect. Estimates depend on their stated conditions, and insufficient evidence leaves the action unresolved. Neither establishes a missed opportunity. The panel leaves automatic coaching unchanged.

## Replay view

The arena is on the left (real minimap, movement trails, obstacles), the GCD swimlanes on the right (one lane of ability usage per player, with real spell icons). Both sides share one clock.

- **Controls**: space plays/pauses; ← / → move ±5 seconds (±1 second with Shift); speed 0.5× / 1× / 2× / 4×; drag the scrubber to go anywhere.
- **Cast bars**: a unit that is casting gets a progress bar under its health bar — gold means the cast finished, red means it was interrupted or cancelled. (Only matches imported or recorded by a recent version have this; re-import an older one to get it.)
- Click any ability chip in a swimlane and the clock jumps to that cast; click a "died" marker to open the death recap.
- The right side of the control bar shows the current **dampening** percentage.

## AI analysis view (optional)

1. Pick a backend on the settings page: an API key (Anthropic, OpenAI or DeepSeek), or a local CLI you already have (Claude Code, agy, or Codex) which needs no key.
2. Click **Structured analysis** — while it runs you see the current step and the elapsed time; the text appears only after it has been checked. The result is a set of findings graded by severity.

**Every finding is verifiable**: "Evidence" highlights the events it cites on the timeline, and "▶ replay this moment" jumps straight to that second in the replay. The AI is only allowed to cite events that actually occurred in the match; findings with citations that don't check out are discarded automatically.

- **Language**: AI replies follow the app language (see [Language](#language)); the toggle that used to sit next to the analyze button is gone. Results for each language are cached separately.
- **Follow-up marks**: each finding can be marked "✓ fixed" or "↻ still doing it". The "most frequent mistakes" section on the statistics page aggregates these marks.

## Ask the coach

Click **Ask the coach** in the top bar (or press Ctrl+K, ⌘K on a Mac) to ask across matches and Solo Shuffle rounds, for example "In my last 10 matches, how often did I break a teammate's crowd control?". It is on the match and statistics pages; **Ask the coach about this round** in a report and in its AI view sets the question to that round.

- **About**: the last 10 matches, yesterday, this match, or all matches (the newest 200 at most). Hit-by-hit damage and healing cover only the newest 30 of them; the answer says so.
- **Grid**: the moments of an answer, by match and round. A cell opens the replay at that second.
- **Conversations** are kept on this computer. Go on with one, search or delete them. Earlier single-match chats are in the list too.
- **Share** an answer as a picture, a web page file or text. Other players are "Player A", "Player B" unless you choose otherwise.
- **Needs** a local CLI, or an Anthropic, OpenAI or DeepSeek API key. The match data sent to the AI holds tags in place of players' names; a name you type yourself is replaced only when that player is in the matches asked about. The numbers of every answer are checked once more before you see it; it can still be wrong.

## Statistics view

Three time ranges — today / 7 days / all: match count and win rate, rating curve (one line per bracket), win rate against each enemy composition (click a row to filter the match list by that spec), win rate by map, and the cross-match aggregate of your **most frequent mistakes** (click the most recent entry to go to that match).

## Settings

- **WoW folder**: changing it restarts the watcher.
- **AI backend**. Choose Anthropic, OpenAI or DeepSeek with an API key, or Claude, agy, Codex, or CodeBuddy with its CLI. Each backend remembers its model. The app detects CLI paths automatically and remembers manual paths per backend.
- **Codex**. Install the [Codex CLI](https://developers.openai.com/codex/cli), then run `codex login` in a terminal and sign in with ChatGPT. Under **Settings → AI analysis**, choose **Codex (local)** and select a model. If detection fails, enter the full path to the CLI. You can also pick an available Codex model from the match report's **Analyze with another model** menu.
- **API key**. Keys are encrypted on disk and the UI only shows whether a key is configured. You can clear a key at any time. The selected provider processes the match summary, including when the request is sent through its local CLI.
- **Language** (top of the page): Chinese or English, for the interface and the AI replies alike (see [Language](#language)).
- **AI self-review** (off by default): after an analysis, the same model checks its own findings once more against the match data — it corrects or removes statements the data does not support and never adds new ones. It costs one extra AI call per analysis (roughly double the AI usage, 1–2 minutes longer). A result that went through it says "AI self-reviewed" above the findings; if the check fails, you get the original findings marked "Not self-reviewed". Turning it on or off makes already-analyzed matches show as not analyzed until you re-run them.

## Troubleshooting

- **The replay says "no position data".** Advanced combat logging was off for that match (see step 3 of first-time setup).
- **Old matches have no cast bars / no composition icons.** Cast data only exists in matches parsed by a newer version — re-import the raw log with "Import historical logs". For the composition icons in the list, use "Rebuild match index" in the developer view.
- **The AI analysis button is greyed out.** The match data is incomplete (the recorder's own unit can't be found). AI review always centers on **you**: both the healer perspective and the DPS perspective (burst alignment, target discipline, interrupt audit) are supported.
- **Can I use it without an API key?** Yes — reports, replay, stats, and the statistics page are all local and don't depend on the AI.
