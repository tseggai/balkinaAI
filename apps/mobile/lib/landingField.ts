/**
 * The chat field of the home screen. The voice overlay draws its Done button and its waiting field
 * in the same place and shape, so both read these numbers.
 */
export const LANDING_FIELD = {
  minHeight: 58,
  radius: 29,
  background: '#f3f4f6',
  paddingHorizontal: 20,
  paddingVertical: 18,
  fontSize: 16,
  send: 42,
  sendInset: 8,
} as const;

/** A rectangle on the screen, as measureInWindow reports it. */
export interface Frame { x: number; y: number; width: number; height: number }
