// The layers Background Video's player, Background Images and Background Particles draw, bottom first.
// The page scripts never talk to each other; these fixed levels alone keep their pictures in order.
// Behind the UI: a full-window image, a part's image, the video, then the particles, so they drift over any picture.
// Over the UI the order is the same: images at overImage, the video at over, the particles at
// overParticles, then the subtitles and labels at top. So a video at full opacity hides the images either way.
export const Z_INDEX = {
  fullscreenImage: '-4',
  partImage: '-3',
  video: '-2',
  particles: '-1',
  overImage: '99996',
  over: '99997',
  overParticles: '99998',
  top: '99999',
};
