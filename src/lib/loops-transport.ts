// emdash-newsletter delivery through Loops transactional email (decision D8).
//
// emdash-newsletter owns the list: subscribers, double opt-in, unsubscribes,
// suppressions, campaigns, tracking and the outbox live in this site's D1. It
// renders every email (newsletter issues and confirmation mails) to HTML and
// hands each message to a transport. This transport delivers it as ONE Loops
// transactional email, filling the template's data variables (exactly these five,
// as defined on the Loops template, Nov 30 2026):
//
//   subject         the message subject
//   preview         the issue's preview text (lifted out of the body's hidden preheader)
//   body            the rendered HTML body, preheader removed
//   unsubscribeUrl  this reader's one-click unsubscribe link (from List-Unsubscribe)
//   from            the sender email address set in Newsletter settings; it must be on
//                   the domain verified in Loops
//
// Why the Loops API and not smtp.loops.so: Loops SMTP does not relay ordinary
// MIME mail. Its message body must be a JSON payload naming a transactional
// template, which is exactly what this API call sends, with one less moving part
// on Workers. The credentials are the same Loops API key.
//
// Secrets (wrangler secret put / .dev.vars): LOOPS_API_KEY, LOOPS_TRANSACTIONAL_ID.
import { EmailSendError, sequentialBatch, toAddress, toList, type EmailTransport, type OutboundEmail } from "emdash-newsletter/transports";

const LOOPS_API = "https://app.loops.so/api/v1";
export const LOOPS_DATA_VARIABLES = ["subject", "preview", "body", "unsubscribeUrl", "from"] as const;

// emdash-newsletter's layout puts the preview text in a hidden div at the top of the body.
const PREHEADER = /<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">([\s\S]*?)<\/div>/;

const decodeEntities = (s: string) =>
	s
		.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
		.replace(/&quot;/g, '"')
		.replace(/&#39;|&apos;/g, "'")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&");

/**
 * Loops drops `body` into a <span style="white-space: pre-wrap"> inside its own
 * template (checked with the render endpoint, Nov 30 2026). So send a fragment,
 * not a whole document: the layout's <style> blocks plus the <body> contents, with
 * the whitespace between tags removed so pre-wrap can't turn line breaks into gaps.
 */
export function toFragment(html: string): string {
	const styles = [...html.matchAll(/<style[^>]*>[\s\S]*?<\/style>/gi)].map((m) => m[0].replace(/\s+/g, " ")).join("");
	const inner = html.match(/<body[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? html.replace(/<!doctype[^>]*>|<\/?html[^>]*>|<head>[\s\S]*?<\/head>/gi, "");
	return (styles + inner)
		.replace(/>\s+</g, "><")
		.replace(/[\r\n]+/g, " ")
		.trim();
}

/** First sentence-ish of the plain-text body, for emails without preview text. */
export function previewFromText(text: string | undefined): string {
	const line = (text ?? "").split(/\n+/).map((l) => l.trim()).find((l) => l.length > 20) ?? "";
	return line.length > 140 ? `${line.slice(0, 137).trimEnd()}…` : line;
}

/** Split the preheader out of the HTML: Loops shows `preview` itself. */
export function splitPreview(html: string): { preview: string; body: string } {
	const m = html.match(PREHEADER);
	if (!m) return { preview: "", body: html };
	// The layout pads the preview with invisible spacer characters; keep only the text.
	const preview = decodeEntities(m[1].replace(/(&#8199;&#65279;&#847; )+$/g, "")).trim();
	return { preview, body: html.replace(PREHEADER, "") };
}

async function workerEnv(): Promise<Record<string, string | undefined>> {
	try {
		const { env } = await import("cloudflare:workers");
		return env as unknown as Record<string, string | undefined>;
	} catch {
		return (globalThis as any).process?.env ?? {};
	}
}

/** The https URL from a List-Unsubscribe header ("<mailto:…>, <https://…>"). */
function unsubscribeFrom(headers?: Record<string, string>): string {
	const raw = Object.entries(headers ?? {}).find(([k]) => k.toLowerCase() === "list-unsubscribe")?.[1] ?? "";
	return raw.match(/<(https?:[^>]+)>/)?.[1] ?? "";
}

export function loopsTransport(): EmailTransport {
	const name = "loops";
	const transport: EmailTransport = {
		name,
		maxBatch: 1,
		async send(message: OutboundEmail) {
			const env = await workerEnv();
			const apiKey = env.LOOPS_API_KEY;
			const transactionalId = env.LOOPS_TRANSACTIONAL_ID;
			if (!apiKey || !transactionalId) {
				throw new EmailSendError(name, "not_configured", "Set LOOPS_API_KEY and LOOPS_TRANSACTIONAL_ID", { retryable: false });
			}
			const [to] = toList(message.to);
			if (!to) throw new EmailSendError(name, "no_recipient", "Message has no recipient", { retryable: false, permanentRecipient: true });

			const { preview, body: fullHtml } = splitPreview(message.html);
			const siteUrl = (env.EMDASH_SITE_URL || "https://labs.lamatic.ai").replace(/\/$/, "");
			const body = toFragment(fullHtml);
			const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" };
			if (message.idempotencyKey) headers["Idempotency-Key"] = message.idempotencyKey.slice(0, 100);

			let res: Response;
			try {
				res = await fetch(`${LOOPS_API}/transactional`, {
					method: "POST",
					headers,
					body: JSON.stringify({
						transactionalId,
						email: to.email,
						// The roster lives in D1; never copy readers into the Loops audience from here.
						addToAudience: false,
						// Every variable on the Loops template is required, and Loops treats "" as
						// missing. Confirmation and other system emails have no preview text or
						// unsubscribe link, so each value falls back to something real.
						dataVariables: {
							subject: message.subject || "Lamatic Labs",
							preview: preview || previewFromText(message.text) || message.subject || "Lamatic Labs",
							body,
							unsubscribeUrl: unsubscribeFrom(message.headers) || `${siteUrl}/newsletter/preferences`,
							from: toAddress(message.from).email,
						},
					}),
				});
			} catch (cause) {
				throw new EmailSendError(name, "network", "Could not reach Loops", { retryable: true, cause });
			}
			// 409: this idempotency key already sent within 24h, so the reader has the email.
			if (res.ok || res.status === 409) return { messageId: message.idempotencyKey };

			let detail = "";
			try {
				detail = ((await res.json()) as { message?: string }).message ?? "";
			} catch {}
			const retryable = res.status === 429 || res.status >= 500;
			const badAddress = res.status === 400 && /email/i.test(detail) && !/variable|transactional/i.test(detail);
			throw new EmailSendError(name, `http_${res.status}`, `Loops ${res.status}: ${detail}`.trim(), { retryable, permanentRecipient: badAddress });
		},
		sendBatch(messages) {
			return sequentialBatch(transport, messages, 4);
		},
		async verify() {
			const env = await workerEnv();
			if (!env.LOOPS_API_KEY || !env.LOOPS_TRANSACTIONAL_ID) return { ok: false, detail: "LOOPS_API_KEY or LOOPS_TRANSACTIONAL_ID is missing" };
			const res = await fetch(`${LOOPS_API}/api-key`, { headers: { Authorization: `Bearer ${env.LOOPS_API_KEY}` } });
			return res.ok ? { ok: true, detail: "Loops API key is valid" } : { ok: false, detail: `Loops rejected the API key (${res.status})` };
		},
	};
	return transport;
}
