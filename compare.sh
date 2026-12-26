#!/bin/sh
set -eu
magick reference.png after.png +append comparison.png
magick reference.png after.png -evaluate-sequence mean overlay.png
magick reference.png after.png -compose difference -composite -channel RGB -separate -evaluate-sequence max -depth 8 difference.png
for image in before after; do
  magick reference.png "$image.png" -compose difference -composite -channel RGB -separate -evaluate-sequence max -depth 8 -write mpr:d +delete \
    \( mpr:d -threshold 0 -format "$image exact mismatch %[fx:100*mean]%%\\n" -write info: +delete \) \
    \( mpr:d -threshold 8% -format "$image over 8% per channel %[fx:100*mean]%%\\n" -write info: +delete \) \
    mpr:d -crop 1352x938+110+71 +repage -threshold 8% -format "$image modal over 8% per channel %[fx:100*mean]%%\\n" info:
done
