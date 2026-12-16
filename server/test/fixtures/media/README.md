# Media fixtures

Generated once with ffmpeg 5.1 and committed (the tests compare the new prober with legacy's on these files, so they must not change between runs). Run in an empty directory:

```sh
# tiny.mp3: 2 s sine, mono, tags title/artist/track 1/2, no chapters, no picture
ffmpeg -hide_banner -loglevel error -f lavfi -i sine=d=2 -ac 1 -ar 22050 -c:a libmp3lame -b:a 32k \
  -map_metadata -1 -metadata title=Tiny -metadata artist=Fixture -metadata track=1/2 -fflags +bitexact tiny.mp3

# tiny-chapters.m4b: 2 s sine, two 1 s chapters, a 16x16 PNG cover as an attached picture
printf ';FFMETADATA1\ntitle=Tiny Chapters\nartist=Fixture\n\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1000\ntitle=Chapter 1\n\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=1000\nEND=2000\ntitle=Chapter 2\n' > chapters.txt
ffmpeg -hide_banner -loglevel error -f lavfi -i sine=d=2 -f lavfi -i color=c=red:s=16x16:d=1 -i chapters.txt \
  -map 0:a -map 1:v -frames:v 1 -map_metadata 2 -map_chapters 2 -ac 1 -ar 22050 -c:a aac -b:a 32k \
  -c:v png -disposition:v:0 attached_pic -fflags +bitexact tiny-chapters.m4b
```
