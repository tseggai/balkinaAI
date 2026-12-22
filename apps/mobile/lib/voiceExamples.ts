/** Example requests shown under the mic and in the voice sheet: they teach what to say. */

const BY_CATEGORY: Record<string, string> = {
  'Beauty & Personal Care': 'A haircut tomorrow afternoon',
  'Health & Wellness': 'A massage this weekend',
  'Fitness & Sports': 'A yoga class tomorrow morning',
  'Rentals & Tours': 'A kayak for two tomorrow',
  'Pet Services': 'Dog grooming on Friday',
  'Food & Nutrition': 'Brunch for four on Sunday',
  Hospitality: 'A table for two tonight at eight',
  'Home Services': 'A cleaner for Saturday morning',
  Automotive: 'An oil change this week',
  'Education & Tutoring': 'A maths tutor on Thursday',
  'Professional Services': 'A meeting with an accountant',
  'Events & Entertainment': 'A photographer for Saturday',
};

const GENERAL = [
  'A haircut tomorrow afternoon',
  'A table for two tonight at eight',
  'A massage this weekend',
  'Dog grooming on Friday',
];

/**
 * Examples for the screen the user is on. Inside a place they follow what the place offers and
 * name it, so the request is searched there ("A kayak for two tomorrow in Porto").
 */
export function voiceExamples(place?: { name: string; categories?: string[] } | null): string[] {
  if (!place) return GENERAL;
  const own = (place.categories ?? []).map((c) => BY_CATEGORY[c]).filter((x): x is string => Boolean(x));
  const list = own.length > 0 ? own : GENERAL;
  return list.slice(0, 4).map((x) => `${x} in ${place.name}`);
}
