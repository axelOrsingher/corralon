/**
 * Line breaking of PDF texts (react-pdf's hyphenation callback). Words are never hyphenated
 * with dictionary rules (the built-in ones are English: "car-ga"), but nothing may overflow a
 * cell or the page: a word longer than `LONG_WORD_LENGTH` (an article code, a URL, a name
 * typed without spaces) can break after its dashes or between any two characters, without
 * drawing a dash.
 */

/** Longer words than this can break anywhere; shorter ones never break. */
export const LONG_WORD_LENGTH = 18;

/** U+00AD: invisible; react-pdf breaks there and removes it. */
export const SOFT_HYPHEN = String.fromCharCode(0xad);

/** Right after a dash that is followed by something else. */
const AFTER_DASH = /(?<=-)(?=[^-])/;

/** A piece of a word; `hyphen: null` breaks there without drawing a dash. */
export interface WordPart {
  string: string;
  hyphen: null;
}

/**
 * Break opportunities of one word (react-pdf calls it for every space-separated word). Soft
 * hyphens in the word (`breakAnywhere`) are break points; a long word breaks after its dashes
 * and, if a piece is still long, between any two characters; any other word stays whole.
 */
export function hyphenateForPdf(word: string): WordPart[] {
  if (word.includes(SOFT_HYPHEN)) {
    return word
      .split(SOFT_HYPHEN)
      .filter((part) => part !== "")
      .map((part) => ({ string: part, hyphen: null }));
  }
  if ([...word].length <= LONG_WORD_LENGTH) return [{ string: word, hyphen: null }];
  return word
    .split(AFTER_DASH)
    .flatMap((piece) => ([...piece].length <= LONG_WORD_LENGTH ? [piece] : [...piece]))
    .map((piece) => ({ string: piece, hyphen: null }));
}

/**
 * Lets a short text break between any two characters (soft hyphens are invisible and react-pdf
 * removes them): for narrow cells, like the article code column, where a 12-character code
 * already does not fit on one line.
 */
export function breakAnywhere(text: string): string {
  return text
    .split(" ")
    .map((word) => [...word].join(SOFT_HYPHEN))
    .join(" ");
}
