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

/**
 * True when a reply puts one specific booking, or the times for one, in front of the customer: a
 * summary, a confirmation, time slots, or a confirm / reserve / request button. Such a reply wants
 * one action, so the app must not add the list of businesses the search behind it returned.
 */
export function proposesBooking(text: string): boolean {
  return /"type"\s*:\s*"(summary_card|confirmed_card|staff_with_slots)"/.test(text)
    || /\[\[button:\s*(confirm|reserve|request|yes,? book|potvrd|rezervi)/i.test(text)
    || /\[\[button:\s*\d{1,2}[:.]\d{2}/.test(text);
}
