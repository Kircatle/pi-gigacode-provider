# Changelog

## [0.1.1] - 2026-12-30

### Changed

- Updated the English and Russian guides and refreshed the GitHub social preview. Extension behavior is unchanged.

## [0.1.0] - 2026-12-30

Install [Pi](https://pi.dev/) and [GigaCode CLI](https://gitverse.ru/features/gigacode/install/), then run `pi install npm:pi-gigacode-provider`. See the [English](https://github.com/Kircatle/pi-gigacode-provider/blob/v0.1.0/README.md) or [Russian](https://github.com/Kircatle/pi-gigacode-provider/blob/v0.1.0/README.ru.md) guide.

### Added

- Connect Pi to GigaCode with `/login` and reuse the installed CLI's session.
- Choose an available model in `/model`. Refresh the list with `/gigacode refresh`.
- Stream Chat Completions and Responses, call Pi tools and cancel requests.
- Check the active CLI and default model with `/gigacode status`. Manage linked Cloud.ru and `red_mad_router` accounts with `/gigacode accounts`.
- Use a private deployment, a custom CA bundle or a separate CLI profile on macOS, Linux and Windows.
