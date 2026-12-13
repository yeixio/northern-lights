# Protecting photos: watermarks, AI signals and poisoning

Admins find these options under **Admin › Site settings › Photo protection**.
All of them are off until an admin turns them on. They apply to every photo
members post. Whoever posted a photo, and admins, still get it clean at full
size when signed in on the website. Profile photos, the logo and the header
picture are left alone.

None of them stops someone who is determined to copy a photo. They make it
show where it came from, tell well-behaved AI companies "no", and make
training on the photos less useful. That is worth having, but it is not a lock.

## Watermark

The site's name, any text you choose, or the logo, in a corner, in the middle,
or repeated all over the photo, with a size and how solid it is. The preview
next to the form shows your newest photo as others will see it.

- Every copy others see is watermarked: the feed sizes, the full-size photo,
  link previews and the RSS feed. Thumbnails (160 px) are too small for one.
- The stored photo is never changed. Change or turn off the watermark and the
  copies are made again the next time someone looks at each photo.
- The watermarked copies count toward the site's storage (about a third of the
  photos' own size).
- Text needs a font on the server. The Docker image has one; on a server
  without any, install `fonts-dejavu-core` (Debian and Ubuntu) or `dejavu-sans-fonts` (Fedora).

## Hidden watermark

A watermark nobody can see. Each copy others see carries your site's number
and the photo's own number, hidden in the photo's fine texture. Under
**Check a photo**, an admin can drop in a photo found anywhere else and see
whether it came from the site, who posted it and when, with a link to the post.

- It survives resizing, recompressing (JPEG, WebP), and screenshots of the
  whole photo.
- It usually doesn't survive cropping, squashing, filters, heavy editing, or an
  AI redrawing the photo. Very smooth pictures, like illustrations or a clear
  sky, have little texture to hide it in, so there it is faint and may not
  be readable.
- Photos also get a copyright line (`© <site name>. All rights reserved.`)
  and a credit in their XMP metadata. That is easy to strip, but anyone who
  looks at a photo's details sees it.
- The site's number is picked the first time it is turned on and never
  changes, so photos marked earlier keep reading as the site's.
- It can be on with or without the visible watermark.

How it works: the photo is looked at as about a thousand 8 x 8 blocks, and in
each block a few middle-frequency DCT coefficients are nudged up or down to
carry one of 48 bits (site, photo and a check sum). Every bit is spread over
about 21 blocks, and reading takes their majority. Busy blocks are nudged more
than flat ones, where the change would show. The code is in `server/hiddenmark.ts`.

## Ask AI companies not to train on photos

Turns on the signals AI companies say they honour:

- `robots.txt` turns away the crawlers that collect training data (GPTBot,
  ClaudeBot, Google-Extended, Applebot-Extended, CCBot, Bytespider,
  Meta-ExternalAgent and others). Search engines and link previews are not
  turned away, so the public page still shows up in search and in chats.
- Every page carries `<meta name="robots" content="noai, noimageai">` and every
  page and photo is sent with `X-Robots-Tag: noai, noimageai`.
- Every served photo carries the IPTC "prohibited for AI/ML training" flag
  (`plus:DataMining`) in its XMP metadata.

Crawlers that ignore these get the photos anyway.

## Poison photos against AI training

Poisoning adds changes to a photo that people can't see but that throw off AI
models trained on it, so a model trained on your photos can't copy a style or
a face well. Glaze and Nightshade are the best known, but they are desktop
apps with no server version. The open-source one that can run as a service is
[Mist v2](https://github.com/psyker-team/mist-v2) (Apache-2.0).

It needs a GPU: Mist v2 takes 3 to 5 minutes per photo on an NVIDIA GPU with
6 GB of memory (Ampere or newer), and far longer on a CPU. So Northern Lights
never runs it itself. You point the site at a service you run on your own
hardware or pay for, and it costs nothing until you do.

How it works:

1. Each photo is sent once to the service, one at a time, in the background.
   Photos already on the site are sent when you turn poisoning on.
2. What comes back is stored next to the photo, and every copy others see is
   made from it (with the watermark and metadata on top when those are on).
   Until a photo is done, its usual copies are shown.
3. If the service fails, the photo is tried again later, waiting longer each
   time (up to a day).

**How well it works.** Poisoning raises the cost of training on your photos but
can be undone. LightShed (USENIX Security 2025) detects and removes the noise
from Glaze, Nightshade and Mist with high accuracy, and simple tricks like
"noisy upscaling" weaken Mist too. Treat it as one more hurdle.

### Running the Mist service

`deploy/poison-service` has a small service around Mist v2. On a machine with
an NVIDIA GPU and the [NVIDIA container toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/):

```
docker build -t nl-poison deploy/poison-service
docker run -d --gpus all -p 8080:8080 -e TOKEN=pick-a-long-secret -v nl-poison-models:/models nl-poison
```

On an AMD Radeon, build `Dockerfile.rocm` instead. It needs only the amdgpu
driver that comes with Ubuntu, not a ROCm install on the machine:

```
docker build -f deploy/poison-service/Dockerfile.rocm -t nl-poison deploy/poison-service
docker run -d --device /dev/kfd --device /dev/dri --group-add video \
  --group-add "$(getent group render | cut -d: -f3)" --security-opt seccomp=unconfined \
  -p 8080:8080 -e TOKEN=pick-a-long-secret -v nl-poison-models:/models nl-poison
```

Most Radeons aren't on ROCm's official list but work when told which family
they belong to: add `-e HSA_OVERRIDE_GFX_VERSION=10.3.0` for an RX 6000 card or
`11.0.0` for an RX 7000 card. xformers doesn't exist for AMD, so Mist runs
without its low-memory mode and wants a card with about 12 GB or more.

The first start downloads the Stable Diffusion 1.5 weights Mist works against
(about 5 GB) into the `/models` volume, and Mist makes a set of comparison
pictures there on the first photo. Then, in **Site settings**, turn on
**Poison photos against AI training**, enter `http://<that machine>:8080/protect`
and the token, and press **Test the service**.

To check the GPU machine before connecting a site, run
`bash deploy/poison-service/try.sh` there from a checkout of this repository.
It finds an NVIDIA or AMD card, builds the service, poisons a picture twice and prints how long each step
took and how visible the noise is.

If the service is on a private address (your home network, `10.x`, `192.168.x`),
set `POISON_PRIVATE_URLS=true` on the Northern Lights server. It is off so that
on hosted sites an admin can't make the server call addresses inside its own
network. Put the service behind HTTPS when it is reached over the internet.

| Variable | Default | |
| --- | --- | --- |
| `TOKEN` | none | Photos are only accepted with `Authorization: Bearer <TOKEN>` |
| `USE_GPU` | `true` | `false` runs Mist on the CPU: it works, but takes a very long time |
| `STRENGTH` | `0.0314` (8/255) | How strong the noise may be. More protects more and shows more |
| `RESOLUTION` | `512` | The size Mist works at; the noise is spread back over the full photo |

### Writing your own service

Any service that speaks this works, whatever tool it runs:

```
POST <the address in Site settings>
Content-Type: image/jpeg            (or image/png, image/webp, image/avif)
Authorization: Bearer <token>       (when a token is set)
<the photo, at most 2560 px on its longest side>

200 OK
Content-Type: image/png             (or any of the types above)
<the poisoned photo>
```

The photo that comes back must have the same shape (width to height) as the
one sent; it may be smaller or larger. Anything else, or any status other than
200, counts as a failure and the photo is tried again later. Northern Lights
waits up to 30 minutes for each photo (`POISON_TIMEOUT_S` changes that).
