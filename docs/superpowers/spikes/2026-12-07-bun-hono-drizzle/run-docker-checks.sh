#!/usr/bin/env bash
# Usage: run-docker-checks.sh <arm64|amd64> <hostPort>
set -u
ARCH=$1; PORT=$2
S=/Users/orhanveli/projects/others/open-source/audiobookshelf-modernize/spike
AUDIO="/Users/orhanveli/projects/others/open-source/sesli_kitap_test/Gunduz Vassaf/Cehenneme Ovgu/Gündüz_Vassaf_-_Cehenneme_Ovgu.mp3"
NAME=abs-spike-$ARCH
URL=http://localhost:$PORT
cd "$S"
T=$(bun src/sign.ts "data/docker-$ARCH/spike.sqlite" root)

echo "===== [$ARCH] start + cold start"
docker rm -f "$NAME" >/dev/null 2>&1
t0=$(perl -MTime::HiRes=time -e 'printf "%.3f", time')
docker run -d --name "$NAME" --platform "linux/$ARCH" -p "$PORT:80" \
  -v "$S/data/docker-$ARCH:/data" -v "$AUDIO:/audio/sample.mp3:ro" "abs-spike:$ARCH" >/dev/null
for _ in $(seq 1 600); do
  [ "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $T" "$URL/audiobookshelf/api/libraries")" = 200 ] && break
  sleep 0.05
done
t1=$(perl -MTime::HiRes=time -e 'printf "%.3f", time')
echo "docker run -> first 200: $(echo "$t1 - $t0" | bc)s"
echo "container uname: $(docker exec "$NAME" uname -m) / $(docker exec "$NAME" bun --version) / $(docker exec "$NAME" sh -c 'cat /etc/alpine-release')"
echo "container logs:"; docker logs "$NAME" 2>&1 | sed 's/^/  /'

echo "===== [$ARCH] check 2 (extension)"
docker exec "$NAME" bun src/check2.ts 2>&1 | tr -s ' \n' ' '; echo

echo "===== [$ARCH] check 3 (libraries)"
curl -s -H "Authorization: Bearer $T" "$URL/audiobookshelf/api/libraries" > "data/docker-$ARCH/new.raw"
cmp data/old.raw "data/docker-$ARCH/new.raw" && echo "BYTE-IDENTICAL vs data/old.raw ($(wc -c < data/old.raw | tr -d ' ') bytes)"
curl -s "$URL/audiobookshelf/api/libraries?token=$T" | cmp - data/old.raw && echo "?token= variant identical"
echo "no token: $(curl -s -o /dev/null -w '%{http_code}' "$URL/audiobookshelf/api/libraries")  bad token: $(curl -s -o /dev/null -w '%{http_code}' -H 'Authorization: Bearer x.y.z' "$URL/audiobookshelf/api/libraries")"

echo "===== [$ARCH] check 4 (socket)"
for p in /audiobookshelf/socket.io /socket.io; do for tr in websocket polling; do
  bun src/socket-client.ts "$URL" "$p" "$tr" "$T" | cut -c1-160
done; done
bun src/socket-client.ts "$URL" /audiobookshelf/socket.io websocket bad.token

echo "===== [$ARCH] check 5 (range)"
SIZE=$(stat -f %z "$AUDIO")
for r in "" "bytes=0-99" "bytes=-500" "bytes=999999999-"; do
  if [ -z "$r" ]; then H=(); else H=(-H "Range: $r"); fi
  out=$(curl -s -D - -o "data/docker-$ARCH/part.bin" "${H[@]}" "$URL/audiobookshelf/spike/audio" | tr -d '\r' | grep -iE '^HTTP|^content-range' | tr '\n' ' ')
  echo "Range '${r:-none}': $out bytes=$(wc -c < "data/docker-$ARCH/part.bin" | tr -d ' ') (file $SIZE)"
done
curl -s -H "Range: bytes=1000-1999" "$URL/audiobookshelf/spike/audio" | cmp - <(dd if="$AUDIO" bs=1 skip=1000 count=1000 2>/dev/null) && echo "slice bytes match file"

echo "===== [$ARCH] check 6 (node-isms)"
docker cp data/dl/FolderTest.rar "$NAME:/tmp/FolderTest.rar"
docker exec -e RAR_FILE=/tmp/FolderTest.rar "$NAME" bun src/check6.ts 2>&1
