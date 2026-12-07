import type {NalAccessUnit} from './types.js';

/** The size, in pixels, the device coded a picture at: the part of the decoded frame that holds the screen. */
export interface CodedSize {
  width: number;
  height: number;
}

/**
 * Every picture of the device's screen stream ends with a trailer after its slice data:
 * `[picture width:16][picture height:16] 00 00 03 00 00 [display width:16][display height:16] 03`.
 * The picture size is the part of the decoded frame that holds the screen. It is normally the whole frame, but
 * some devices (an iPad (A16) on iPadOS 27.0) encode stretches of the stream with the screen scaled into a
 * smaller top-left region, e.g. 1632x2176 of a 1648x2384 frame, and switch sizes without a key frame.
 */
const TRAILER_LENGTH = 14;
/** Same bound `appium-ios-remotexpc` applies to the trailer it parses. */
const MAX_DIMENSION = 16384;

const isVcl = (nal: Buffer) => nal.length > 0 && ((nal[0] >> 1) & 0x3f) < 32;
const isDimension = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) > 0 && (value as number) <= MAX_DIMENSION;

/**
 * The picture size the device reports for one access unit: `size` when the source parsed the trailer already (and
 * stripped it, as remotexpc does when the version in use provides it), otherwise the trailer still on its last slice.
 * Undefined when neither is there or the values are out of range; then the picture fills the decoded frame.
 */
export function pictureSizeOf(au: Pick<NalAccessUnit, 'nals' | 'size'>): CodedSize | undefined {
  if (au.size) {
    const {codedWidth, codedHeight} = au.size;
    return isDimension(codedWidth) && isDimension(codedHeight) ? {width: codedWidth, height: codedHeight} : undefined;
  }
  const slice = au.nals.findLast(isVcl);
  // The NAL header and some slice data come before the trailer.
  if (!slice || slice.length <= TRAILER_LENGTH + 2) {
    return undefined;
  }
  const start = slice.length - TRAILER_LENGTH;
  if (
    slice[start + 4] !== 0 ||
    slice[start + 5] !== 0 ||
    slice[start + 6] !== 3 ||
    slice[start + 7] !== 0 ||
    slice[start + 8] !== 0 ||
    slice[slice.length - 1] !== 3
  ) {
    return undefined;
  }
  const width = slice.readUInt16BE(start);
  const height = slice.readUInt16BE(start + 2);
  const display = [slice.readUInt16BE(start + 9), slice.readUInt16BE(start + 11)];
  return [width, height, ...display].every(isDimension) ? {width, height} : undefined;
}
