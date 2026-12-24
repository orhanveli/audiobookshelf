<div align="center">
  <img alt="Audiobookshelf banner" src="images/banner.svg" width="600">
</div>

# Audiobookshelf (fork)

Audiobookshelf is a self-hosted audiobook and podcast server. This repository is a fork of [advplyr/audiobookshelf](https://github.com/advplyr/audiobookshelf), based on version 2.38.0, with a new server (Bun, Hono, and Drizzle) and a new web app (React). It looks and works like the original and uses the same database.

Coming from 2.38.0? Read the [upgrade guide](docs/upgrade-to-2.39.md) first. It also explains how to go back.

<img alt="Library with audiobook covers" src="images/DemoLibrary.png">

## Features

- Stream all audio formats on the fly
- Search for podcasts, add them, and download episodes automatically
- Several users, each with their own permissions and progress, in sync across devices
- Find library changes without a manual scan
- Upload books and podcasts by drag and drop
- Back up your metadata every day
- Fetch metadata and covers from several sources, including Storytel, D&R, and Kitapyurdu
- Edit chapters and look them up with the [Audnexus API](https://audnex.us/)
- Merge audio files into one M4B file, and embed metadata and covers
- Read EPUB, PDF, CBR, and CBZ files, and send ebooks to an e-reader
- Open RSS feeds for podcasts and audiobooks
- Install the web app on your device, and cast to Chromecast

## Limits of this fork

- Docker on Linux is the only supported way to run it, on `amd64` and `arm64`.
- It has no apps of its own. It keeps the interface that the [Android and iOS apps](https://github.com/advplyr/audiobookshelf-app) of the original project use.
- The original project doesn't support this fork. Don't report problems with it there.
- The path in the web address is always `/audiobookshelf`, unless you build your own image with another `ROUTER_BASE_PATH`.

## Installation

Copy [docker-compose.yml](docker-compose.yml), change the folders in it, and start the server:

```sh
docker compose up -d
```

Open `http://<address of your server>:13378` and create the first user. The upgrade guide says how to build the image yourself [if 2.39.0 isn't published yet](docs/upgrade-to-2.39.md#if-2390-isnt-published-yet).

Images are named `ghcr.io/orhanveli/audiobookshelf:<version>`. Use a full version such as `2.39.0`, so that you decide when to update. The tag `edge` follows the `master` branch and can break.

The original project's documentation also applies to most of this fork:

- [Folder structure and file names](https://audiobookshelf.org/docs/category/libraries), which the server uses to recognize your books
- [Reverse proxy setup](https://audiobookshelf.org/docs/category/reverse-proxy); the proxy must support WebSocket connections

## Run from source

You need [Bun](https://bun.sh/) 1.4.5 and [FFmpeg](https://ffmpeg.org/) (`ffmpeg` and `ffprobe` on your `PATH`).

Install the packages, build the web app, and start the server:

```sh
bun install
bun --bun run --cwd client build
bun server/src/index.ts
```

Open `http://localhost:3333/audiobookshelf`. The server keeps its data in `config/` and `metadata/` in the current folder. To change these folders or the port, set `CONFIG_PATH`, `METADATA_PATH`, and `PORT`. The Docker image also contains [nusqlite3](https://github.com/mikiher/nunicode-sqlite) for searches that ignore accents; from source, set `NUSQLITE3_PATH` to its library file if you want the same.

To work on the web app, keep the server running and start the development server in a second terminal. It reloads the page when you change a file in `client/`:

```sh
bun run --cwd client dev
```

Open `http://localhost:3000/audiobookshelf/`.

Check your changes:

```sh
bun run --cwd server typecheck
bun run --cwd client typecheck
bun run --cwd client test
```

The server tests in `server/` and the comparison with 2.38.0 in `contract/` also need the old server. `scripts/fetch-legacy.sh` unpacks it from the tag `v2.38.0` into `legacy/`, which Git ignores. Build it once with Node.js 24, then run the tests:

```sh
git fetch origin tag v2.38.0
scripts/fetch-legacy.sh
(cd legacy && npm ci && npm run build:server)
(cd server && bun test)
```

The code is in three folders:

- `server/` is the server. Read [server/PORTING.md](server/PORTING.md) before you change it.
- `client/` is the web app. Its conventions are in [client/PORTING.md](client/PORTING.md).
- `contract/` compares the new server with 2.38.0. See [contract/README.md](contract/README.md).

[docs/api](docs/api/README.md) describes part of the HTTP API as OpenAPI, and what a custom metadata provider has to answer.

## Security

[SECURITY.md](SECURITY.md) describes how to report a security problem and what the server protects against. If GitHub shows no Report a vulnerability button for this repository, the private channel is turned off. Don't publish the details of a problem in that case.

## Credits and license

[advplyr](https://github.com/advplyr) and the [contributors](https://github.com/advplyr/audiobookshelf/graphs/contributors) of the original project created Audiobookshelf, and its translators made it available in many languages. Like the original, this fork is licensed under the [GNU General Public License v3.0](LICENSE).
