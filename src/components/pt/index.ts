// Portable Text renderers for blocks imported from beehiiv. Merged over EmDash's
// built-ins (image, table, code, pullquote, button, iframe, htmlBlock).
import Callout from "./Callout.astro";
import Heading from "./Heading.astro";
import LinkCard from "./LinkCard.astro";
import YouTube from "./YouTube.astro";

export const ptComponents = {
	type: { linkCard: LinkCard, callout: Callout, embed: YouTube },
	block: { h1: Heading, h2: Heading, h3: Heading, h4: Heading, h5: Heading, h6: Heading },
};
