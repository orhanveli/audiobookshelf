#!/bin/sh
# FFMPEG_PATH for contract cases that cancel an m4b encode: the merge (the only run with -acodec) starts 5 s late, everything else runs at once.
# The sleep keeps no output pipe open: a server that kills this script must see its stderr close at once.
for arg in "$@"; do
  [ "$arg" = "-acodec" ] && sleep 5 >/dev/null 2>&1
done
exec ffmpeg "$@"
