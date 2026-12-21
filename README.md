# omp-lot-map

A live, animated work map for [omp](https://github.com/can1357/oh-my-pi): stations for you, the model, memory,
files, shell, network, browser, agents, skills and hooks, with a pulse flying to each as omp works.

Ported from [alexeyw/lot-map](https://github.com/alexeyw/lot-map) (MIT), upstream 0.16.1 (commit
`62be8fd`). The drawing, the shell-line reader, the labels, the feed and the words are upstream's; the tool
classification, the board, the state and the surface are written for omp.

## Where it shows

- **iTerm2** with the [Browser Plugin](https://iterm2.com/browser-plugin.html) (and Settings > Advanced >
  "Enable browser-style profiles" on): a split pane beside omp, colored from your session's theme.
  Needs `osascript`; macOS only. The first run asks for Automation permission.
- **Anywhere else:** a text widget above the editor. `/lot-map` also prints a localhost URL you can open in any browser.

## Commands

- `/lot-map` reopens the pane (and re-reads the iTerm2 colors).
- With `keepClosed`: `/lot-map` alone turns the map off where it is on show and on anywhere else; `/lot-map on` and
  `/lot-map off` say which.

## Configuration

State lives in `~/.omp/agent/lot-map/`:

- `config.json` (optional, read at startup): upstream's option names, as JSON. Lists may be arrays or comma strings.
  - Looks: `theme` (`auto`/`dark`/`light`), `layout` (`you-top`/`you-bottom`), `coreName` (replaces the omp logo),
    `language` (`en`, `ru`, `es`, `fr`, `de`, `it`, `pt`, `pt-BR`, `vi`), `colors` (`accent=#ff9900, ground…`),
    `background` (`solid`/`transparent`), `motion` (`full`/`reduced`), `textSize` (`caption`/`footnote`/`body`),
    `paneBackground` (`theme`/`transparent`/`#rrggbb`: the page's own ground).
  - What it shows: `memoryServers`, `memoryCommands`, `memorySubcommands`, `memoryPaths`, `memoryLabels`,
    `serverStations` (`server=station`), `commandStations` (`command=station`), `hookReasons`, `subagentNames`
    (the step rows name the subagent), `contextCost` (each row and station shows about how many tokens its calls
    added to the context).
  - Behavior: `openAtStart` (`false`: the map opens on `/lot-map` alone), `keepClosed` (a pane you close by hand
    stays closed for that session; iTerm2 is asked every 3 s whether the pane is still there).
- `models.json`: the last model used per folder, under a hash of the folder's path; written by the extension.
- `closed.json`: with `keepClosed`, the ids of the last 200 sessions the map was turned off in.

## Not carried over from upstream

Claude Code's tool names, hook-injected memory records, refusals from other extensions, the terminal picture and
braille map (`terminalView`, `frameRate`, `cellShape`), `contextWindow`, `logRows`, `guardedHooks` and
`hookRecords`: those options are accepted and do nothing here.

## Development

`npm test` runs the omp classifier tests and the tests ported from upstream (`test/upstream.test.ts`). Link it into omp with `omp plugin link .`.
