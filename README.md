# GigaCode for Pi

[![npm version](https://img.shields.io/npm/v/pi-gigacode-provider)](https://www.npmjs.com/package/pi-gigacode-provider)
[![Tests](https://github.com/Kircatle/pi-gigacode-provider/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/Kircatle/pi-gigacode-provider/actions/workflows/test.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-3aa684)](https://github.com/Kircatle/pi-gigacode-provider/blob/main/LICENSE)

**English** · [Русский](https://github.com/Kircatle/pi-gigacode-provider/blob/main/README.ru.md) · [Changelog](https://github.com/Kircatle/pi-gigacode-provider/blob/main/CHANGELOG.md)

Use your GigaCode models in [Pi](https://pi.dev/). This **unofficial** extension reuses your GigaCode CLI session so you can stream replies and call Pi tools without copying API keys. It is maintained independently of the GigaCode team.

[Install](#install) · [Quick start](#quick-start) · [Commands](#commands) · [Private deployments](#private-deployments) · [Troubleshooting](#troubleshooting)

## Install

Install [Pi](https://pi.dev/) and the [GigaCode CLI](https://gitverse.ru/features/gigacode/install/), then run the following command in your terminal.

```sh
pi install npm:pi-gigacode-provider
```

To try it for one session, run `pi -e npm:pi-gigacode-provider`. If you already installed from GitHub or a local path, use `pi list` and remove the previous source before switching to npm.

<details>
<summary>GitHub, local and project installs, updates and removal</summary>

To install the latest source from GitHub, run `pi install git:github.com/Kircatle/pi-gigacode-provider`.

To use an unpacked archive or local checkout, run `pi install "$PWD"` from the extension directory. Pi loads the extension from that directory, so keep it in place.

To install for one project, run the install command from that project with `--local`. Pi asks you to trust the project before loading local extensions.

Run `pi update --extensions` to update installed extensions. To uninstall, run `pi remove npm:pi-gigacode-provider` or use the source shown by `pi list`. For a project install, add `--local` to the removal command and run it from the project.

</details>

## Quick start

1. Start `pi` in a project. For an internal GigaCode server, see [Private deployments](#private-deployments) first.
2. Run `/login` and choose **GigaCode**. If the CLI needs a new session, follow the browser link and wait for Pi to confirm.
3. Run `/model`, search for `gigacode`, and select a model from your account.

Try this prompt to check that the model can use Pi's `read` tool.

```text
Read README.md. How do I run the tests?
```

![Pi selects a GigaCode model, calls read on README.md and opens the linked accounts menu](https://raw.githubusercontent.com/Kircatle/pi-gigacode-provider/main/docs/demo.gif)

Recorded in Pi with simulated models, replies and account data. View stills of the [model picker](https://github.com/Kircatle/pi-gigacode-provider/blob/main/docs/models.png), [tool call](https://github.com/Kircatle/pi-gigacode-provider/blob/main/docs/read.png) and [accounts](https://github.com/Kircatle/pi-gigacode-provider/blob/main/docs/accounts.png).

After signing in, you can also run Pi from your shell. Replace `MODEL_ID` with an ID from the first command.

```sh
pi --list-models gigacode
pi --model 'gigacode/MODEL_ID' -p 'Summarize the changes in the current git diff.'
```

## Commands

![Pi suggests status, refresh and accounts after you type /gigacode followed by a space](https://raw.githubusercontent.com/Kircatle/pi-gigacode-provider/main/docs/commands.png)

| In Pi | What it does |
| --- | --- |
| `/login` → **GigaCode** | Link your CLI session or sign in again. |
| `/model` | Pick a model by name or ID. |
| `/gigacode` or `/gigacode status` | Show the CLI path, model count, and default model. |
| `/gigacode refresh` | Fetch the latest model list immediately. |
| `/gigacode accounts` | Manage Cloud.ru and `red_mad_router`. View your plan and balance when available. |
| `/logout` → **GigaCode** | Clear the link and model cache in Pi. Your CLI session stays active. |

### Link another account

Run `/gigacode accounts` and select **Connect** for an available provider. Finish signing in through your browser, then confirm in Pi to check the connection and refresh the model list. Only providers enabled for your account appear. To unlink one, use `/auth` in the GigaCode CLI.

## Private deployments

If your organization's CLI already connects to the right service, start with `/login`. The extension relies on the CLI to discover the endpoints.

To select another deployment, set the **configuration URL** before starting Pi. Replace the example with the endpoint supplied by your administrator.

```sh
GIGACODE_LLM_CONFIG_URL=https://gigacode.example.com/api/v2/config pi
```

In PowerShell, set the variable for the current session before starting Pi.

```powershell
$env:GIGACODE_LLM_CONFIG_URL = "https://gigacode.example.com/api/v2/config"
pi
```

**Can sign-in and models use different hosts?** Yes. The service supplies the browser sign-in link and model endpoints. In CLI 26.11.141, the endpoint that checks whether sign-in is complete must share the configuration URL's scheme, host, and port. If you only have the login and model URLs, ask for the GigaCode configuration endpoint.

| Environment variable | When to use it |
| --- | --- |
| `GIGACODE_LLM_CONFIG_URL` | You have the full configuration endpoint. This takes priority over the base URL. |
| `GIGACODE_LLM_BASE_URL` | You have a service base URL. The CLI appends `/api/v2/config`. |
| `GIGACODE_CA_BUNDLE` | Your organization supplies a PEM file with trusted CA certificates. Use its absolute path. |
| `GIGACODE_HOME` | You keep a separate CLI profile. The default is `~/.gigacode`. |
| `PI_GIGACODE_ROOT` | Pi needs the absolute path to a trusted CLI installation. |

After changing profiles or endpoints, restart Pi, run `/login`, then `/gigacode refresh`.

<details>
<summary>Keep work and personal accounts separate</summary>

Use a dedicated CLI profile and Pi agent directory to separate credentials, settings and cached models. For a single session on macOS or Linux, run the following command.

```sh
GIGACODE_HOME="$HOME/.gigacode-work" pi --agent-dir "$HOME/.pi/work" -e npm:pi-gigacode-provider
```

If the CLI itself lives under `~/.gigacode/bin`, set `PI_GIGACODE_ROOT` to its installation directory before switching profiles.

</details>

## How it works

- **Authentication.** The CLI manages tokens in a separate process. Pi records the connection in `auth.json` without storing GigaCode tokens. Background refreshes never open a browser.
- **Model discovery.** Pi caches model metadata in `models-store.json` for up to 15 minutes between automatic checks. The extension checks the CLI profile and endpoint overrides before reusing that list. A failed refresh leaves the last successful list intact.
- **Streaming.** Pi handles Chat Completions and Responses, including tool calls, cancellation, and token counts. Image input and reasoning levels depend on the model and the server.
- **Tools and data.** GigaCode receives Pi's system prompt, conversation, tool definitions, and tool results. Pi controls file access and shell commands. The CLI's hooks, tool permissions, and MCP servers stay in the CLI.
- **Limits and cost.** If the server omits an output limit, the extension uses up to 8,192 tokens within the model's context window. Pi shows zero USD because the extension has no pricing data. Your GigaCode plan determines charges.

## Troubleshooting

| Symptom | What to try |
| --- | --- |
| GigaCode is missing from the login menu | Run `pi list` to check the installation, then restart Pi. Use `/login` inside Pi. In Pi 1.12.0, `pi auth login` skips extension providers. |
| Pi cannot find the CLI | Start Pi with the launcher's directory (e.g. `/usr/local/bin`) on `PATH`. To select a specific installation, set `PI_GIGACODE_ROOT` to the absolute path of the directory containing `bin`, `lib`, and `runtime` (e.g. `/opt/gigacode`), or the parent with `current-version.txt`. |
| A model is missing or has changed | Run `/gigacode refresh`, then reopen `/model`. Check `/gigacode accounts` if the model belongs to a linked provider. |
| The CLI build is incompatible | Check `pi --version` and `gigacode --version` against the tested versions below. Run `npm run test:cli` from the source directory. |

If you set `PI_GIGACODE_ROOT`, the extension uses only that location. Otherwise, it checks managed installations first, then the standalone launcher under `~/.gigacode/bin`, then system installations on `PATH`. On Windows the first managed location is `%LOCALAPPDATA%\Programs\gigacode-cli`. All platforms also check `~/.local/opt/gigacode-cli`.

The extension searches absolute directories on `PATH` in order for `gigacode` (`gigacode.cmd` on Windows). It follows symlinks and small wrappers that call the launcher by its absolute path. Windows wrappers can also use `%~dp0` to refer to the script's own directory. Run `/gigacode status` to see which installation Pi found.

## Development

The extension loads internal JavaScript modules from the installed CLI using its bundled Node.js runtime. CLI updates can change those interfaces. Tested on macOS with **Pi 1.12.0** and **GigaCode CLI 26.11.141**.

Use Node.js 22.19 or later for development.

```sh
npm ci
npm run check
npm test
npm run test:cli
```

`npm test` exercises a clean Pi install, model selection, streaming, and tool calls against a simulated backend. [GitHub Actions](https://github.com/Kircatle/pi-gigacode-provider/actions/workflows/test.yml) runs this suite and the type check on Linux, Windows, and macOS.

`npm run test:cli` checks the installed CLI with separate sign-in and model hosts, a temporary profile, and mocked HTTP responses. Neither suite needs a live account.

## License and credits

The extension is available under the [MIT license](https://github.com/Kircatle/pi-gigacode-provider/blob/main/LICENSE). GigaCode CLI is installed separately.

The [GigaCode icon](https://github.com/Kircatle/pi-gigacode-provider/blob/main/docs/gigacode.svg) comes from the [GigaCode extension for VS Code](https://gitverse.ru/features/gigacode/install/) v26.11.92 via [herdr-gigacode](https://github.com/Kircatle/herdr-gigacode). The project's MIT license excludes that icon. The npm package omits it.
