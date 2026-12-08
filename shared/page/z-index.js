// The layers Background Video's player and Background Images draw, bottom first. The two page scripts
// never talk to each other; these fixed levels alone keep their pictures in order.
// Behind the UI: a full-window image, a part's image, then the video.
// Over the UI the order is the same: images at overImage, the video at over, then the subtitles and
// labels at top. So a video at full opacity hides the images in its picture either way.
export const Z_INDEX = { fullscreenImage: '-3', partImage: '-2', video: '-1', overImage: '99997', over: '99998', top: '99999' };
