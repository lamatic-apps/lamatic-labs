// Global header and footer, copied verbatim from labs.lamatic.ai (baseline capture,
// Nov 2026). Labels keep the live site's typos ("lates", "safer,and"): fixing them
// is a visible change that needs an allowed-diffs entry approved at gate H2.
// Icons are Phosphor icon names, the set the live site uses.

export interface NavLink {
	label: string;
	href: string;
	description?: string;
	icon?: string;
}

export interface NavGroup {
	label: string;
	/** Large items with icon + description, shown first in the dropdown. */
	featured?: NavLink[];
	/** Plain links listed after the featured items. */
	links?: NavLink[];
}

export type NavItem = NavLink | NavGroup;

export const isGroup = (item: NavItem): item is NavGroup => "featured" in item || "links" in item;

export const HEADER_LOGO = { href: "https://lamatic.ai/", src: "/brand/lamatic-ai-logo.png", alt: "Lamatic.ai", width: 810, height: 140 };

export const HEADER_NAV: NavItem[] = [
	{
		label: "Product",
		featured: [
			{ label: "Build", description: "Build AI faster, easier, and cheaper.", href: "https://lamatic.ai/product/build", icon: "path" },
			{ label: "Deploy", description: "Scale faster, safer,and smarter", href: "https://lamatic.ai/product/deploy", icon: "rocket-launch" },
			{ label: "Optimize", description: "Deliver high performance AI", href: "https://lamatic.ai/product/optimize", icon: "chart-line" },
		],
		links: [
			{ label: "Changelog", href: "https://product.lamatic.ai/changelog" },
			{ label: "Roadmap", href: "https://product.lamatic.ai/roadmap" },
			{ label: "Integrations", href: "https://lamatic.ai/integrations" },
		],
	},
	{
		label: "Solutions",
		featured: [
			{ label: "Startups", description: "Build, validate with confidence.", href: "https://lamatic.ai/solutions/startup", icon: "cube" },
			{ label: "Enterprise", description: "Scale securely, and maximize ROI.", href: "https://lamatic.ai/solutions/enterprise", icon: "buildings" },
			{ label: "Non-Profits", description: "Empower your mission", href: "https://lamatic.ai/solutions/non-profit", icon: "heart-straight" },
			{ label: "Agency", description: "Reduce development overhead", href: "https://lamatic.ai/solutions/agency", icon: "globe" },
		],
	},
	{ label: "Docs", href: "https://lamatic.ai/docs" },
	{
		label: "Resources",
		featured: [
			{ label: "Case Studies", description: "Learn about Lamatic’s impact", href: "https://lamatic.ai/case-studies", icon: "smiley-wink" },
			{ label: "Lamatic Connect", description: "Engage in discussion and contribute", href: "https://lamatic.ai/docs/slack", icon: "slack-logo" },
			{ label: "Community", description: "Get the lates updates and roadmap", href: "https://lamatic.ai/community", icon: "users" },
			{ label: "Lamatic Labs", description: "AI Tips, tricks and Techniques", href: "https://labs.lamatic.ai/", icon: "test-tube" },
		],
	},
	{ label: "Pricing", href: "https://lamatic.ai/pricing" },
];

export const HEADER_ACTIONS = {
	login: { label: "Login", href: "https://studio.lamatic.ai/signup?UTM_SRC=labs" },
	demo: { label: "Get a Demo", href: "https://lamatic.ai/request-demo" },
};

export const FOOTER = {
	logo: { href: "https://lamatic.ai", src: "/brand/labs-combination-mark.png", alt: "Lamatic Labs", width: 512, height: 165 },
	tagline: "🧪 Distilling the best tips, tricks & techniques for Agentic development",
	social: [
		{ label: "X", href: "https://x.com/amanintech", icon: "x-logo" },
		{ label: "LinkedIn", href: "https://linkedin.com/company/lamatic", icon: "linkedin-logo" },
		{ label: "YouTube", href: "https://www.youtube.com/@lamatic-ai", icon: "youtube-logo" },
	],
	// "© 2026 Lamatic.ai." on the live site; the year is computed (allowed diff from January).
	copyrightHolder: "Lamatic.ai.",
};

/** Home page copy: the visible hero tagline differs from the meta description on purpose. */
export const HOME = {
	title: "Lamatic Labs",
	tagline: "Distilling the best tips, tricks & techniques for Agentic development",
	metaTitle: "Home | Lamatic Labs",
	metaDescription: "🧪 Distilling the best tips, tricks & techniques for GenAI application development",
	/** Editor picks for the Featured row, in order (live site, Nov 2026). Overridden by posts marked `featured`. */
	featuredFallback: [
		"lamatic-ai-the-operating-system-for-ai-agents",
		"lamatic-ai-renews-soc-2-type-2",
		"lamatic-cli-and-real-time-cost-in-logs",
		"ai-agent-evaluation-framework-2026",
	],
	/** Tags list (8), in the live order. Editors can override it with the `home-tags` menu. */
	tagsFallback: ["research", "community", "launch-week", "how-to", "spotlight", "guides", "announcements", "product-updates"],
};
