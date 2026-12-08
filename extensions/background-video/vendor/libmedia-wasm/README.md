The wasm modules libmedia loads at run time, so nothing is fetched from its default CDN (jsDelivr).
Unchanged from github.com/zhaohappy/libmedia tag v1.4.0 (commit b0f4c88b), matching the pinned
`@libmedia/avplayer` 1.4.0. Only the `-simd` builds are kept (every current browser has wasm SIMD),
and only the codecs MKV films use. LGPL-3.0, see COPYING.LGPLv3.

To update, with a libmedia clone at the new tag:

    git archive <tag> dist/resample/resample-simd.wasm dist/stretchpitch/stretchpitch-simd.wasm \
      dist/decode/{aac,ac3,av1,dca,eac3,flac,h264,hevc,mp3,mpeg2video,mpeg4,opus,pcm,vorbis,vp8,vp9}-simd.wasm \
      | tar -x -C vendor/libmedia-wasm --strip-components=1
