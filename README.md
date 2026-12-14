[![Contributors][contributors-shield]][contributors-url]
[![Stargazers][stars-shield]][stars-url]
[![Issues][issues-shield]][issues-url]
[![MIT License][license-shield]][license-url]
[![Curated with FAIRshare](https://raw.githubusercontent.com/fairdataihub/FAIRshare/main/badge.svg)](https://fairdataihub.org/fairshare)
[![DOI][zenodo-shield]][zenodo-url]

[contributors-shield]: https://img.shields.io/github/contributors/fairdataihub/fairdataihub-bot.svg?style=flat-square
[contributors-url]: https://github.com/fairdataihub/fairdataihub-bot/graphs/contributors
[stars-shield]: https://img.shields.io/github/stars/fairdataihub/fairdataihub-bot.svg?style=flat-square
[stars-url]: https://github.com/fairdataihub/fairdataihub-bot/stargazers
[issues-shield]: https://img.shields.io/github/issues/fairdataihub/fairdataihub-bot.svg?style=flat-square
[issues-url]: https://github.com/fairdataihub/fairdataihub-bot/issues
[license-shield]: https://img.shields.io/github/license/fairdataihub/fairdataihub-bot.svg?style=flat-square
[license-url]: https://github.com/fairdataihub/fairdataihub-bot/blob/main/LICENSE
[zenodo-shield]: https://zenodo.org/badge/DOI/10.5281/zenodo.7602308.svg
[zenodo-url]: https://doi.org/10.5281/zenodo.7602308

# fairdataihub bot GitHub App

A GitHub App built with [Probot](https://github.com/probot/probot). We use this bot to handle tasks related to the fairdataihub organization. You can find the source code for the bot at [fairdataihub/fairdataihub-bot](https://github.com/fairdataihub/fairdataihub-bot).

You can use this bot as a template for your own bot or as a reference for how to use the probot framework.

## Setup

```sh
# Install dependencies
pnpm install

# Run the bot
pnpm start

# Run the tests, type checker and linter
pnpm test
pnpm typecheck
pnpm lint
```

The bot is written in TypeScript. Node.js runs it directly by stripping the types, so there is no build step, but it needs Node.js 24.12 or newer.

## Environment Variables

Variables can be set in the environment or in a `.env` file.

- `APP_ID` (required): ID of the GitHub App.
- `PRIVATE_KEY` (required): Private key of the GitHub App, in PEM format.
- `WEBHOOK_SECRET` (required in production): Webhook secret of the GitHub App. The bot refuses to start in production without it, because Probot would use a publicly known default and webhooks could be forged.
- `SLACK_WEBHOOK_URL` (optional): Slack incoming webhook URL for notifications.
- `OPENROUTER_API_KEY` (optional): [OpenRouter](https://openrouter.ai) key. See [Model](#model).
- `OPENROUTER_MODEL` (optional): Model to use, `anthropic/claude-haiku-5.5` by default. It has to support structured outputs and work with reasoning turned off.
- `OPENROUTER_PRIVATE_REPOS` (optional): Set to `true` to also use the model for private repositories.
- `GITHUB_PAT` (optional): Personal access token used to star repositories, which GitHub Apps cannot do, and as a fallback for release reactions.
- `WEBHOOK_DEDUP_REDIS_URL` (optional): Redis connection string for cross-instance webhook de-duplication.
- `REDIS_URL` (optional): Fallback Redis connection string if `WEBHOOK_DEDUP_REDIS_URL` is not set. Probot also reads this variable and then uses `ioredis` for request throttling, which it downloads at startup if it is not installed. Prefer `WEBHOOK_DEDUP_REDIS_URL` if you only need de-duplication.

If no Redis URL is configured, or Redis is unavailable, the bot uses in-memory de-duplication. This works in single-instance deployments but does not prevent duplicates across multiple instances.

## Model

With an `OPENROUTER_API_KEY`, the bot asks a model to:

- Judge which details an issue is missing, instead of looking for keywords
- Add a summary and a fitting last line to the Slack messages about issues, pull requests and releases
- Label new issues as `bug` or `enhancement`. If the repository does not have the label, it is only suggested in Slack

The title and description are sent to OpenRouter, along with the author's own comments when checking an issue for missing details, and the names of up to 100 changed files for pull requests, but never the code. OpenRouter only passes them to providers that do not collect data. Pull requests from forks are never sent, and private repositories are left out unless `OPENROUTER_PRIVATE_REPOS` is set. The model never writes comments on GitHub: it only decides which of the prepared texts and labels the bot uses. If it fails or takes longer than 4 seconds, the bot works as it does without a key.

## Docker

```sh
# 1. Build container
docker build -t fairdataihub-bot .

# 2. Start container
docker run -p 3000:3000 -e APP_ID=<app-id> -e PRIVATE_KEY=<pem-value> -e WEBHOOK_SECRET=<secret> fairdataihub-bot
```

## Backfill

`pnpm backfill` stars every repository in the fairdataihub organization and reacts to all of their releases as the `GITHUB_PAT` user. It is only needed once, when setting up the bot.

## Contributing

If you have suggestions for how fairdataihub-bot could be improved, or want to report a bug, open an issue! We'd love all and any contributions.

For more, check out the [Contributing Guide](CONTRIBUTING.md).

## License

[MIT](LICENSE) © 2023 fairdataihub
