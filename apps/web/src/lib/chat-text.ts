/**
 * The chat app draws no Markdown images, and the model sometimes writes one anyway
 * (`![Great Package](https://…/photo.jpg)` under each package). The answer is streamed in
 * pieces, so an image can be split across several of them: this filter holds back a piece that
 * may be the start of an image until it is clear whether it is one, and then drops it.
 */
const IMAGE = /^!\[[^\]\n]*\]\([^)\n]*\)/;
/** The start of something that can still become an image. */
const IMAGE_START = /^!(\[[^\]\n]*(\]\(?[^)\n]*)?)?$/;
const MAX_HELD = 700;

export interface TextFilter {
  /** Feed the next piece; returns what can be sent on now. */
  push(chunk: string): string;
  /** End of the answer: returns whatever was still held back. */
  flush(): string;
}

export function markdownImageFilter(): TextFilter {
  let held = '';
  return {
    push(chunk: string): string {
      let text = held + chunk;
      held = '';
      let out = '';
      for (;;) {
        const at = text.indexOf('!');
        if (at === -1) return out + text;
        out += text.slice(0, at);
        text = text.slice(at);
        const image = IMAGE.exec(text);
        if (image) {
          text = text.slice(image[0].length);
          continue;
        }
        if (IMAGE_START.test(text) && text.length < MAX_HELD) {
          held = text;
          return out;
        }
        out += '!';
        text = text.slice(1);
      }
    },
    flush(): string {
      const rest = held;
      held = '';
      return rest;
    },
  };
}
