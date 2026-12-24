# Test only, never published: legacy 2.38.0 from its released image on top of the new image, so both servers use the same
# ffmpeg and ffprobe and every difference the parity suite finds is the server's own.
# docker build -f contract/legacy.Dockerfile --build-arg NEXT_IMAGE=<new image> -t <name> contract
ARG NEXT_IMAGE
ARG LEGACY_IMAGE=ghcr.io/orhanveli/audiobookshelf:2.38.0
FROM ${LEGACY_IMAGE} AS legacy

FROM ${NEXT_IMAGE}
COPY --from=legacy /usr/local/bin/node /usr/local/bin/node
# Not a new folder in /: a case lists the root directory.
COPY --from=legacy /app /opt/legacy
COPY --from=legacy /usr/local/lib/nusqlite3 /usr/local/lib/nusqlite3
WORKDIR /opt/legacy
CMD ["node", "dist-server/index.js"]
