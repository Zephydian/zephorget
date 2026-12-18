import type { Recipe } from './recipe.ts';

/**
 * States with a comprehensive consumer privacy law in effect. Some sites only remove listings for people who live in one.
 * Updated with each release. Illinois, for example, has bills but no law yet (December 2026).
 */
export const PRIVACY_LAW_STATES: readonly string[] = [
  'CA', 'CO', 'CT', 'DE', 'IA', 'IN', 'KY', 'MD', 'MN', 'MT', 'NE', 'NH', 'NJ', 'OR', 'RI', 'TN', 'TX', 'UT', 'VA',
];

/** Whether this site will remove a listing for someone living in this state. Unknown counts as yes: we try. */
export function removesIn(recipe: Pick<Recipe, 'states'>, state: string | undefined): boolean {
  return recipe.states !== 'privacy_law_states' || (!!state && PRIVACY_LAW_STATES.includes(state));
}

export const NOT_IN_STATE = 'This site only removes listings for people in states with a privacy law, and yours doesn’t have one yet. Zephorget will offer it again if that changes.';
