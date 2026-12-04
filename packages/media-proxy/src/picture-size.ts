/** Width and height in pixels. */
export interface PictureSize {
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
const TRAILER_MIDDLE = Buffer.from([0, 0, 3, 0, 0]);
const TRAILER_END = 3;

const isVcl = (nal: Buffer) => nal.length > 0 && ((nal[0] >> 1) & 0x3f) < 32;

/**
 * The picture size the device reports for one access unit: `size` when the source parsed the trailer already (and
 * stripped it, as remotexpc does), otherwise the trailer still on its last slice. Undefined when neither is there;
 * then the picture fills the decoded frame.
 */
export function pictureSizeOf(au: {
  nals: readonly Buffer[];
  size?: {codedWidth: number; codedHeight: number};
}): PictureSize | undefined {
  if (au.size && au.size.codedWidth > 0 && au.size.codedHeight > 0) {
    return {width: au.size.codedWidth, height: au.size.codedHeight};
  }
  const slice = au.nals.findLast(isVcl);
  // The NAL header and some slice data come before the trailer.
  if (!slice || slice.length <= TRAILER_LENGTH + 2) {
    return undefined;
  }
  const trailer = slice.subarray(slice.length - TRAILER_LENGTH);
  if (!trailer.subarray(4, 9).equals(TRAILER_MIDDLE) || trailer[TRAILER_LENGTH - 1] !== TRAILER_END) {
    return undefined;
  }
  const width = trailer.readUInt16BE(0);
  const height = trailer.readUInt16BE(2);
  return width > 0 && height > 0 ? {width, height} : undefined;
}
