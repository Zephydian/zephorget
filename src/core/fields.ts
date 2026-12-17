import { z } from 'zod';

/** Every detail a recipe may ask for. Anything else (SSN, ID numbers...) is rejected by the recipe validator. */
export const FIELDS = [
  'first_name', 'middle_name', 'last_name', 'email', 'phone',
  'street', 'city', 'state', 'zip', 'birth_year', 'birth_date', 'listing_url',
] as const;
export type Field = (typeof FIELDS)[number];
export const isField = (name: string): name is Field => (FIELDS as readonly string[]).includes(name);

const text = z.string().trim().min(1).max(200);

/** One person per install. Relatives, SSNs and ID documents are deliberately impossible to store. */
export const profileSchema = z.strictObject({
  first_name: text,
  middle_name: text.optional(),
  last_name: text,
  email: z.email(),
  city: text,
  state: z.string().regex(/^[A-Z]{2}$/, 'Use the two-letter state code'),
  birth_year: z.string().regex(/^(19|20)\d{2}$/),
  street: text.optional(),
  zip: z.string().regex(/^\d{5}$/).optional(),
  phone: text.optional(),
  birth_date: z.iso.date().optional(),
  other_names: z.array(text).max(20).default([]),
  past_cities: z.array(text).max(50).default([]),
  other_emails: z.array(z.email()).max(20).default([]),
});
export type Profile = z.infer<typeof profileSchema>;

/** The basics Claude may see before any approval, used to find and judge listings. */
export function searchDetails(p: Profile) {
  return {
    first_name: p.first_name, middle_name: p.middle_name, last_name: p.last_name,
    other_names: p.other_names, city: p.city, state: p.state, past_cities: p.past_cities, birth_year: p.birth_year,
  };
}
