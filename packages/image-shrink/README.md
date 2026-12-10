# @calimero-apps/image-shrink

Shrinks a picked image before upload, so storage is not billed for a camera original.

```ts
import { shrinkImage } from "@calimero-apps/image-shrink";

const blob = await shrinkImage(file, { maxSide: 2048, quality: 0.85 }); // both optional
```

The longest edge is scaled down to `maxSide` and the image is re-encoded as PNG when it has transparency, else JPEG.
It returns `file` itself when the result would not be smaller, for GIF and SVG, for anything that is not an image, and when decoding fails.
