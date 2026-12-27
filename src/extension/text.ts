/** Text from websites, made safe to put next to Zephorget's own words. */
/** Letters written another way become plain ones, and what can't be seen goes. */
export const tidy = (text: string) => text.normalize('NFKC').replace(/[\p{Cf}\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\ufe00-\ufe0f]|[\u{e0000}-\u{e0fff}]/gu, '').replace(/[\s\p{Cc}\u2800]+/gu, ' ').trim();
/** Only what Zephorget adds itself is in [square brackets], so nothing a site writes can pass for it, however it's put together. */
export const plain = (text: string) => tidy(text).replace(/[“”„‟″‶❝❞〝〞〟«»]/g, '"').replace(/[^\P{Ps}({‚]|[⎡⎢⎣]/gu, '(').replace(/[^\P{Pe})}]|[⎤⎥⎦]/gu, ')');
export const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
