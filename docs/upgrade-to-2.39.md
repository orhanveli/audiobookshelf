# Upgrade from 2.38.0 to 2.39.0

This guide is for you if you run one Audiobookshelf container at home. You make a backup, try the new version on a copy of your data, and then switch. You can go back to 2.38.0 at any time.

Version 2.39.0 has a new server and a new web app. They look and work like 2.38.0, and your database keeps its format.

- [What changes](#what-changes)
- [Before you start](#before-you-start)
- [1. Make a backup](#1-make-a-backup)
- [2. Try the new version on a copy](#2-try-the-new-version-on-a-copy)
- [3. Switch](#3-switch)
- [4. Go back to 2.38.0](#4-go-back-to-2380)
- [Troubleshooting](#troubleshooting)
- [Test list](#test-list)

## What changes

### Schedules can run at other times

Check your schedules for backups, library scans, and podcast downloads. Simple ones, such as "every day at 1:00", stay the same. These forms change:

- Steps inside a range count from the start of the range. Hours `1-23/2` ran at 2, 4, 6, and so on; they now run at 1, 3, 5, and so on.
- `*/2` in the day-of-month field ran on even days and now runs on odd days. Steps in the month field also count from 1, so `*/3` means January, April, July, and October.
- In a list, each step applies only to its own part. Minutes `*/15,5` ran every minute; they now run at 0, 5, 15, 30, and 45.
- Weekday ranges that end on Sunday now mean the days they name. `fri-sun` ran from Sunday to Friday and now runs from Friday to Sunday. `mon-sun` ran only on Sunday and Monday and now runs every day.

The server skips a stored library scan schedule that isn't valid and writes a line in the log. It refuses a new one when you save it.

### Data from before 2.35.0 needs a stop at 2.38.0

- The new server doesn't open a database from a version before 2.35.0. Start 2.38.0 once with that database, then switch.
- The new server refuses a backup from a version before 2.35.0. Restore that backup on 2.38.0, make a new backup there, and use the new one.

### Some OpenID providers no longer work

This matters only if you sign in through a provider such as Authentik or Keycloak. The new server refuses a provider that sends unsigned tokens (signing algorithm `none`) or signs with an RSA key shorter than 2048 bits. Fix the provider's settings first, and make sure that one admin can sign in with a password.

### Only environment variables configure the server

Start options such as `--port` and the `dev.js` file have no effect. The Docker image never needed them. Your existing environment variables keep their names.

### Restores are stricter

- The server refuses a restore while a scan, download, encode, or other task runs, and the message names the task. After an upload, wait about 10 seconds, because the server is still looking at the new files.
- The server checks a backup before it changes anything.
- A large database makes the server silent for a few seconds during a restore. In our test with 20,000 books and 200,000 progress entries, the health check got no answer for about 4 seconds. If you have your own health check, give it a timeout of 30 seconds.

### `docker stop` needs its 10 seconds

Docker waits 10 seconds by default before it ends a container by force. Don't set a shorter time. The server uses the wait to finish or cancel its work, and work that needs longer is cut off.

You can read the other changes in the [full list of differences](superpowers/plans/2026-12-24-plan-5-deviations.md). The [detailed notes](superpowers/plans/2026-12-16-plan-3-release-notes.md) name the original project's issue numbers.

### What we haven't tested

- A real power cut. We ended the server by force during downloads and encodes, and every original audio file was still in the library or in the item cache under `/metadata`. A power cut can lose more, because the disk might not have written everything yet.
- A real old processor. The image contains a build for processors without AVX2, such as many Celeron and Atom models, but nobody has started it on one yet.
- The phone apps, casting, and a real OpenID provider. The [test list](#test-list) covers them.

## Before you start

You need a terminal on the computer that runs Docker. If Docker answers "permission denied", put `sudo` in front of each `docker` command.

The commands assume that your container is named `audiobookshelf` and that you open it on port 13378. Look up your own values:

```sh
docker ps
```

Then list the folders and volumes your container uses. The left side is the folder or volume on your computer, and the right side is the folder inside the container. Keep the output; you need it in steps 2 and 3.

```sh
docker inspect -f '{{range .Mounts}}{{if .Name}}{{.Name}}{{else}}{{.Source}}{{end}}{{println " ->" .Destination}}{{end}}' audiobookshelf
```

List your own environment variables too. If the command prints nothing, you have none. The values can be secret, so don't share the output:

```sh
docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' audiobookshelf | grep -vE '^$|^(PATH|NODE_VERSION|YARN_VERSION|NUSQLITE3_DIR|NUSQLITE3_PATH)=|^(PORT=80|NODE_ENV=production|SOURCE=docker|CONFIG_PATH=/config|METADATA_PATH=/metadata)$'
```

The last command shows the other settings:

```sh
docker inspect -f 'user: {{.Config.User}}, network: {{.HostConfig.NetworkMode}}, restart: {{.HostConfig.RestartPolicy.Name}}' audiobookshelf
```

If you use `docker run` in step 2 or 3, give the new container the same settings:

- Each environment variable as `-e NAME=value`. Without your `TZ`, all schedules run in another time zone.
- The user, if there is one, as `--user VALUE`. Without it, the new server creates files that the old one can't change after you go back.
- The network, if it isn't `default` or `bridge`, as `--network VALUE`.

The list of folders must contain `/config` and `/metadata`. If one is missing, stop here: that data lives inside the container, and the commands in this guide don't copy it.

Open the web app and look up the version at the bottom of the side bar. If it's older than 2.38.0, first move to `ghcr.io/orhanveli/audiobookshelf:2.38.0`, sign in once, and continue from there. If it's newer than 2.38.0, don't switch, because nobody has tested that database with this version.

### If 2.39.0 isn't published yet

You can build the image yourself. This gives it the same name, so the other commands stay the same:

```sh
git clone --branch feat/modernize-stack https://github.com/orhanveli/audiobookshelf.git audiobookshelf-source &&
docker build -t ghcr.io/orhanveli/audiobookshelf:2.39.0 audiobookshelf-source
```

Docker uses your own build as long as it has this name. After 2.39.0 is published, get the published one with `docker pull ghcr.io/orhanveli/audiobookshelf:2.39.0`.

## 1. Make a backup

The backup needs free space in your home folder, at most as much as `/config` and `/metadata` use now. This block stops the server, so that the database doesn't change during the copy, and saves both folders to one file in the folder `abs-backup` in your home folder:

```sh
mkdir -p "$HOME/abs-backup" &&
docker stop audiobookshelf &&
docker run --rm --volumes-from audiobookshelf:ro -v "$HOME/abs-backup:/backup" alpine sh -c '
  f=/backup/audiobookshelf-$(date +%Y%m%d-%H%M%S).tar.gz &&
  tar czf "$f.part" -C / --exclude "config/replaced-*" --exclude "metadata/replaced-*" config metadata &&
  gzip -t "$f.part" &&
  tar tzf "$f.part" | grep -qx config/absdatabase.sqlite &&
  mv "$f.part" "$f" &&
  echo "The backup is complete: ${f##*/}"'
```

The last line must say `The backup is complete` and name the file. Its name contains the date and time (UTC), so a new backup never replaces an older one. If that line is missing, you don't have a backup: a file that ends in `.part` isn't complete, and you can always delete it. Read the error, for example "No space left on device", and run the block again.

This file doesn't contain your audiobooks and podcasts. Your usual backup of those files must exist too.

The server is stopped now. Continue with step 2, or start it again with `docker start audiobookshelf`.

## 2. Try the new version on a copy

Make the copy. This block stops the server if it runs, and refuses to write over an earlier copy:

```sh
docker stop audiobookshelf &&
docker volume create abs-test-config &&
docker volume create abs-test-metadata &&
docker run --rm --volumes-from audiobookshelf:ro -v abs-test-config:/copy/config -v abs-test-metadata:/copy/metadata alpine sh -c '
  if [ -n "$(ls -A /copy/config)$(ls -A /copy/metadata)" ]; then echo "There is an earlier copy. Remove it first."; exit 1; fi
  cp -a /config/. /copy/config/ &&
  cp -a /metadata/. /copy/metadata/ &&
  echo "The copy is complete."'
```

If the last line isn't `The copy is complete.`, remove the copy with the commands [at the end of this step](#remove-the-copy), and run the block again.

Start your old server again. You can keep using it during the test:

```sh
docker start audiobookshelf
```

Now start the new version next to it, on port 13379. Replace `/path/to/audiobooks` and `/path/to/podcasts` with your own folders. The folder after the first colon must be the same as in your list from [Before you start](#before-you-start), or the server can't find your books. Keep `:ro` at the end: it makes the folder read-only, so the test can't change your files. Add your own settings from that list too, such as `-e TZ=...`.

```sh
mkdir -p "$HOME/abs-test-media" &&
docker run -d --name abs-test -p 13379:80 \
  -v abs-test-config:/config \
  -v abs-test-metadata:/metadata \
  -v /path/to/audiobooks:/audiobooks:ro \
  -v /path/to/podcasts:/podcasts:ro \
  -v "$HOME/abs-test-media:/test-media" \
  ghcr.io/orhanveli/audiobookshelf:2.39.0
```

After a few seconds, look at the log. It must say `Init v2.39.0` and `Listening on`:

```sh
docker logs abs-test
```

Open `http://<address of your server>:13379/audiobookshelf` in a private browser window and sign in with your usual name and password. In a normal window, the two servers share a sign-in cookie and sign each other out.

The copy is a full server with your settings:

- It sends notifications and email like the real one. Turn off your notifications in the copy under Settings > Notifications.
- What you listen to on the copy doesn't reach your real server.
- If your backups are in a folder outside `/metadata`, don't add that folder to the copy. Two servers must not share one backup folder, because each one removes unfinished backup files there when it starts.
- Uploads, podcast downloads, and encodes can't write to your read-only folders. For these tests, add a library in the copy that uses `/test-media`.

Work through the [test list](#test-list).

### Remove the copy

These commands delete only the test container and its two volumes. Your own data stays as it is:

```sh
docker stop abs-test
docker rm abs-test
docker volume rm abs-test-config abs-test-metadata
```

## 3. Switch

Wait until no scan, download, or encode runs. If you used your old server after step 1, run step 1 again, so that your newest backup has everything.

Never run the old and the new server on the same folders at the same time.

### With Docker Compose

Change only the `image` line in your `docker-compose.yml`:

```yaml
    image: ghcr.io/orhanveli/audiobookshelf:2.39.0
```

Then run these commands in the folder of that file:

```sh
docker compose up -d
```

If you don't have a compose file, you can start from the [example](../docker-compose.yml). First run the first block of [With `docker run`](#with-docker-run), so that the old container is out of the way. The example creates new, empty volumes for `/config` and `/metadata`; to keep your data, put your own folders there. If your list from [Before you start](#before-you-start) shows volume names instead of folders, name them at the end of the file. Without these lines, Compose creates new, empty volumes:

```yaml
volumes:
  config:
    external: true
    name: your-config-volume
  metadata:
    external: true
    name: your-metadata-volume
```

### With `docker run`

Stop the old container and keep it under another name. The last line makes sure that Docker never starts it again by itself, because two servers on the same database can damage it:

```sh
docker stop audiobookshelf &&
docker rename audiobookshelf audiobookshelf-2.38 &&
docker update --restart=no audiobookshelf-2.38
```

If you run this block a second time, Docker stops the new container and then reports that the name is in use. Start the container again with `docker start audiobookshelf`.

Start the new one with your own folders, port, and settings from [Before you start](#before-you-start). If your list shows a volume name instead of a folder, write that name in front of the colon:

```sh
docker run -d --name audiobookshelf --restart unless-stopped -p 13378:80 \
  -v /path/to/config:/config \
  -v /path/to/metadata:/metadata \
  -v /path/to/audiobooks:/audiobooks \
  -v /path/to/podcasts:/podcasts \
  ghcr.io/orhanveli/audiobookshelf:2.39.0
```

### After the switch

Open the web app and reload the page once, because your browser might still show the old app.

If the page asks you to create the first user, the server found an empty `/config` folder. Don't create a user. Your data is still in the old place: stop the new container, compare the folders with your list, and start it again with the right ones.

Then check three places:

1. The side bar shows v2.39.0.
2. Your libraries and your listening progress are there.
3. Settings > Backups shows the next backup at the time you expect.

## 4. Go back to 2.38.0

Your database works with both versions. We switched a test database from 2.39.0 to 2.38.0 and back, also after a forced stop, and no entry was lost. What you did on 2.39.0, such as listening progress and new books, stays. A backup made on 2.39.0 also restores on 2.38.0.

Your schedules run at their old times again. If you encoded or embedded files, don't restore a backup on 2.38.0 before you save the originals, as described in [An encode failed because the disk was full](#an-encode-failed-because-the-disk-was-full). A restore there empties `/metadata/cache`, where they are kept.

### With Docker Compose

Change the `image` line back:

```yaml
    image: ghcr.io/orhanveli/audiobookshelf:2.38.0
```

```sh
docker compose up -d
```

### With `docker run`

Remove the new container and start the old one again. Your data isn't in the container, so removing it deletes nothing. The first line stops the block if there is no old container to go back to:

```sh
docker container inspect -f 'Found {{.Name}}' audiobookshelf-2.38 && {
  docker stop audiobookshelf && docker rm audiobookshelf
  docker rename audiobookshelf-2.38 audiobookshelf &&
  docker update --restart=unless-stopped audiobookshelf &&
  docker start audiobookshelf
}
```

If the new container was never created, Docker reports `No such container: audiobookshelf` and the block goes on. If Docker reports `No such container: audiobookshelf-2.38`, the old container already has its old name, or you deleted it. Check with `docker ps -a`: if `audiobookshelf` is there with the image `2.38.0`, run `docker update --restart=unless-stopped audiobookshelf` and `docker start audiobookshelf`.

If you deleted the old container, remove the new one with `docker stop audiobookshelf` and `docker rm audiobookshelf`. Then use the `docker run` command from step 3 with `2.38.0` at the end.

### Put a backup file back

You need this only if the data itself is damaged. **Everything since that backup is lost**, including listening progress. The block puts back the database, the covers, the author images, and the metadata files of your books. List your backups, and choose the newest one from before the damage:

```sh
ls -lh "$HOME/abs-backup"
```

Put its name in the third line of this block, after `FILE=`:

```sh
docker stop audiobookshelf &&
docker run --rm --volumes-from audiobookshelf --mount "type=bind,source=$HOME/abs-backup,target=/backup,readonly" \
  -e FILE=audiobookshelf-DATE-TIME.tar.gz \
  alpine sh -c '
  set -e
  if grep -qE " /metadata/(items|authors) " /proc/mounts; then echo "Your items or authors folder has its own volume. This block does not work for your setup."; exit 1; fi
  file="/backup/$FILE"
  gzip -t "$file"

  # Unpack everything next to the live files. After an error, remove only what was unpacked.
  name=replaced-$(date +%Y%m%d-%H%M%S)
  c="/config/$name"
  m="/metadata/$name"
  mkdir "$c"
  trap "rm -r $c" EXIT
  mkdir "$m"
  trap "rm -r $c $m" EXIT
  tar xzf "$file" -C "$c" --exclude "config/replaced-*" config
  tar xzf "$file" -C "$m" --exclude config --exclude "metadata/replaced-*" --exclude metadata/cache --exclude metadata/backups --exclude metadata/logs
  test -s "$c/config/absdatabase.sqlite"

  # Swap. From here on, nothing is deleted.
  trap - EXIT
  for x in /config/absdatabase.sqlite*; do if [ -e "$x" ]; then mv "$x" "$c/"; fi; done
  mv "$c"/config/absdatabase.sqlite* /config/
  for x in items authors; do
    if [ -d "$m/metadata/$x" ]; then
      if [ -e "/metadata/$x" ]; then mv "/metadata/$x" "$m/"; fi
      mv "$m/metadata/$x" /metadata/
    fi
  done
  echo "Restored $FILE. The replaced files are in $c and $m"' &&
docker start audiobookshelf
```

The block needs free space for the unpacked backup, both in `/config` and in `/metadata`. It changes nothing until it has unpacked all of it. If the line `Restored` is missing, the server stays stopped. Read the error, correct it, and run the block again. If the error came from `gzip`, `tar`, `mkdir`, or Docker, for example "No space left on device", your current files are unchanged, and you can also start the server with `docker start audiobookshelf`.

The block doesn't delete the files it replaces. It moves them to the two new folders that the `Restored` line names, and each run makes its own. Your own backups in `/metadata/backups` and the files in `/metadata/cache` stay as they are.

If you replaced a cover after that backup, the server can still show the replaced one, because it keeps small copies of covers in its cache. This command deletes only these copies. The server makes new ones, and you can run it again at any time:

```sh
docker exec audiobookshelf find /metadata/cache/covers /metadata/cache/images -type f -delete
```

Don't click Purge Items Cache or Purge All Cache for this. Both also delete the original audio files that an encode or embed keeps in `/metadata/cache/items`.

When the server works and you no longer need the replaced files, you can delete these folders. Put the date and time from the `Restored` line in both names:

```sh
docker run --rm --volumes-from audiobookshelf alpine rm -r /config/replaced-DATE-TIME /metadata/replaced-DATE-TIME
```

## Troubleshooting

### The container stops right after the start

Read the last lines of the log:

```sh
docker logs --tail 20 audiobookshelf
```

If the log says that the database is older than the minimum supported 2.35.0, stop the new container and start 2.38.0 once with the same folders, then try again.

If the last lines say `permission denied`, continue with the next section.

### The log says `permission denied`

The server may not read or write its own files, and it stops before it changes your database. The line with `FATAL` names the path and the user that the server runs as. Look up who owns the files. For the copy from step 2, use the name `abs-test`:

```sh
docker run --rm --volumes-from audiobookshelf:ro alpine ls -ldn /config /config/absdatabase.sqlite /metadata
```

The third and fourth columns are the numbers of the user and the group, for example `1000 1000`. The new container needs the same numbers:

- If both are `0`, the files belong to root. Leave out `--user`.
- Otherwise, use `--user` with these numbers, for example `--user 1000:1000`.

To change it, remove the container with `docker stop` and `docker rm`, and run the `docker run` command from step 2 or 3 again with the right user. With Docker Compose, correct or remove the `user:` line and run `docker compose up -d`. Your data isn't in the container, so removing it deletes nothing.

If the numbers are already the same, the path in the `FATAL` line belongs to someone else. Put that path at the end of the command above to see its owner.

### An encode failed because the disk was full

When you encode a book to M4B, the server first moves the original files to `/metadata/cache/items`. If the disk with your library fills up during the encode, only the first file might still be in the book's folder. The others are safe in the cache, but you have to put them back yourself.

Until the book is complete again, don't click Purge Items Cache or Purge All Cache in the settings: both delete these originals.

1. Free enough space on the disk for the whole book.
2. Open the book in the web app. The last part of the address, after `/item/`, is the item ID.
3. List the saved files with their dates. Replace `ITEM_ID` with the ID:

   ```sh
   docker exec audiobookshelf ls -l /metadata/cache/items/ITEM_ID
   ```

   An earlier encode or embed of the same book also leaves files here. If you see names with a number, such as `01 (2).mp3`, or if the book has folders such as `CD1` and `CD2`, skip step 4 and use the block for [one file](#copy-one-file) instead.

4. Copy the files to the book's folder. Replace the ID, the folder, and the file type `mp3` if yours is different:

   ```sh
   docker exec -e ITEM=ITEM_ID -e BOOK="/audiobooks/Author/Book" audiobookshelf sh -c '
     cd "/metadata/cache/items/$ITEM" && for f in *.mp3; do
       [ -e "$BOOK/$f" ] || { cp "$f" "$BOOK/.$f.part" && mv "$BOOK/.$f.part" "$BOOK/$f"; }
       if cmp -s "$f" "$BOOK/$f"; then echo "OK $f"; else echo "NOT THE SAME $f"; fi
     done'
   ```

   Every line must start with `OK`. The block never replaces a file in the book's folder, and you can run it again. If a line says `NOT THE SAME`, the copy failed, or the book's folder has another file with that name. Free more space, or move that file out of the book's folder, and run the block again.

5. In the menu of the book, click Re-Scan, and check that all files are there and play.

Only after every file is `OK` can you purge the cache.

#### Copy one file

Compare the dates in the list to find the files of the last encode. Files with the same name get a number in the cache, so `01 (2).mp3` can be `01.mp3` from another folder, or a different version of the same file. Copy each one under its right name, and play it to be sure:

```sh
docker exec -e FROM="/metadata/cache/items/ITEM_ID/01 (2).mp3" -e TO="/audiobooks/Author/Book/CD2/01.mp3" audiobookshelf sh -c '
  [ -e "$TO" ] || { cp "$FROM" "$TO.part" && mv "$TO.part" "$TO"; }
  if cmp -s "$FROM" "$TO"; then echo "OK $TO"; else echo "NOT THE SAME $TO"; fi'
```

## Test list

Do this on the copy from step 2. **By hand only** means that no automatic test covers the point, so your check is the only one.

### Start and data

- [ ] The log shows `Init v2.39.0` and no line with `ERROR` or `FATAL`.
- [ ] Every library is there, with the same number of items as on the old server.
- [ ] Your progress in a book you are listening to is the same as on the old server.
- [ ] A user with limited access sees only their own libraries and books.
- [ ] `docker stop abs-test` ends within 10 seconds, and after `docker start abs-test` everything is still there.
- [ ] If your server has an old Celeron, Atom, or similar processor, the container starts and a book plays. **By hand only**

### The 15 screens

Open each screen on the old and the new server, once in a wide window and once on a phone. Layout, colors, text, and icons must be the same.

- [ ] Sign-in page: you can sign in, and a wrong password shows a message.
- [ ] Home: the shelves have the same names. Discover shows random books, so its content differs.
- [ ] Library: covers, sorting, and filters give the same result, and scrolling loads more books.
- [ ] Series: each series shows its books in the right order.
- [ ] Page of a book: cover, details, chapters, and files are complete.
- [ ] Page of a podcast: the episodes are listed, and the newest ones are there.
- [ ] Edit window of a book, Details tab: a changed title is saved and shown at once.
- [ ] Player: it opens at the bottom, plays, skips, and changes the speed.
- [ ] EPUB reader with the dark theme: the text is readable, and the page is kept after you close it.
- [ ] Podcast search: a search shows results with covers.
- [ ] Settings: the switches have the same positions, and the help text appears when you point at an icon.
- [ ] Settings > Users: all users are listed.
- [ ] Upload, with files chosen but not sent: title, author, and files are listed.
- [ ] Your account page: name and type are right.
- [ ] Settings > Backups: the schedule and the list of backups are right.

### Schedules

- [ ] Settings > Backups: the next run is at the time you expect.
- [ ] Each library with automatic scans: its Schedule tab shows the times you expect.
- [ ] Each podcast with automatic downloads: its Schedule tab shows the times you expect.
- [ ] Set the backup schedule in the copy to a few minutes from now: a new backup appears at that time.

### Backup and restore

- [ ] Click Create Backup: the new backup appears in the list with a size.
- [ ] Change the title of a book, then restore that backup: the old title is back, and you can still use the server.
- [ ] Start a library scan and restore a backup while it runs: the server refuses, and the message names the scan. On a small library the scan might end too soon.

### Uploads and tools, in the `/test-media` library

- [ ] Upload a book: it appears in the library after a short wait.
- [ ] Encode a book with several files to M4B: the book has one file, and it plays with its chapters.
- [ ] Add a podcast and download an episode: it appears and plays.

### Search for metadata

Open the Match tab of a book and search with each provider you use. Automatic tests cover the last three with recorded answers only, so they can't notice a change on the real site.

- [ ] Your usual provider finds a book you know.
- [ ] Storytel finds a book, with its title, author, and cover. **By hand only**
- [ ] D&R finds a book, with its title, author, and cover. **By hand only**
- [ ] Kitapyurdu finds a book, with its title, author, and cover. **By hand only**

### Phone apps

Add the copy as a second server in the app: `http://<address of your server>:13379`. All points in this group are **by hand only**.

- [ ] You can sign in.
- [ ] A book streams, also after you lock the phone.
- [ ] After a minute of listening, the web app shows the new position.
- [ ] Mark a finished book as not finished in the app: the web app shows the same, and a kept position doesn't jump to 0 (issue 5844 of the original project).
- [ ] Download a book, turn on airplane mode, listen for a few minutes, and turn it off again: the web app shows the new position and the listening time.
- [ ] Download several podcast episodes in one go: all of them finish.
- [ ] Cast a book, if you use casting. Also try a file that your device can't play directly, so that the server has to convert it: both play and can skip.

### OpenID sign-in, if you use it

At your provider, first add the copy's address as a second allowed callback: `http://<address of your server>:13379/audiobookshelf/auth/openid/callback`. Automatic tests use a stand-in for the provider, so all points here are **by hand only**.

- [ ] You can sign in through the provider in the web app, and you get your own account.
- [ ] You can sign out, and you can sign in again.
- [ ] You can sign in through the provider in the phone app.
- [ ] An admin can still sign in with a password.
