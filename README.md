# omp-lot-map

A live, animated work map for [omp](https://github.com/can1357/oh-my-pi): stations for you, the model, memory,
files, shell, network, browser, agents, skills and hooks, with a pulse flying to each as omp works.

Ported from [alexeyw/lot-map](https://github.com/alexeyw/lot-map) (MIT), pinned at commit
`8511afd822ac3f670a2f3d799fece3b931c320c7`. The drawing and shell-line reading are upstream's; the tool
classification, board and surface are rewritten for omp.

## Where it shows

- **iTerm2** with the [Browser Plugin](https://iterm2.com/browser-plugin.html) (and Settings > Advanced >
  "Enable browser-style profiles" on): a split pane beside omp, colored from your session's theme.
  Needs `osascript`; macOS only. The first run asks for Automation permission.
- **Anywhere else:** a text widget above the editor. `/lot-map` also prints a localhost URL you can open in any browser.

## Commands

- `/lot-map` reopens the pane (and re-reads the iTerm2 colors).

## Configuration

State lives in `~/.omp/agent/lot-map/`:

- `config.json` (optional, read at startup): upstream's option names — `theme`, `layout`, `coreName`, `language`,
  `colors`, `memoryServers`, `memoryCommands`, `memorySubcommands`, `memoryPaths`, `memoryLabels`, `hookReasons`.
- `models.json`: the last model used per folder; written by the extension.

## Not carried over from upstream

Hook-injected memory records, refusals from other extensions, PowerShell-specific parsing, and upstream's
0.13–0.16 security and shell-reading fixes (this port is at upstream 0.12).

## Development

`npm test` runs the classifier test. Link it into omp with `omp plugin link .`.
