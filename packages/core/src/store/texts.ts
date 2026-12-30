/* eslint-disable no-control-regex -- these are what must not be there */

/** Control characters, and those that change the direction of what follows: a name could look like another. */
const DECEPTIVE = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]/;
const DECEPTIVE_IN_LINES = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]/g;

/** A name or a description on one line, as short as those of a manifest. */
export function isPlainText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.length <= 256 && !DECEPTIVE.test(value);
}

/** Text of several lines from someone else, cut and without what could deceive. */
export function toPlainLines(text: string, maxLength: number): string {
  return text.slice(0, maxLength * 2).replaceAll('\r\n', '\n').replaceAll('\t', '  ').replace(DECEPTIVE_IN_LINES, '').slice(0, maxLength);
}
