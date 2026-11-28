import type { APIRoute } from "astro";

// Signup stub until WP 3.2 connects it to Loops. It already enforces the
// contract the real route keeps: JSON or form body, a valid email, a known set
// of fields, and a honeypot that must stay empty. It stores and sends nothing.
const ALLOWED = new Set(["email", "source", "signupPage", "company", "utm_source", "utm_medium", "utm_campaign"]);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const POST: APIRoute = async ({ request }) => {
	let body: Record<string, unknown>;
	try {
		body = request.headers.get("content-type")?.includes("application/json")
			? await request.json()
			: Object.fromEntries(await request.formData());
	} catch {
		return Response.json({ ok: false, error: "invalid body" }, { status: 400 });
	}
	if (Object.keys(body).some((k) => !ALLOWED.has(k))) return Response.json({ ok: false, error: "unexpected field" }, { status: 400 });
	if (body.company) return Response.json({ ok: false, error: "rejected" }, { status: 400 });
	if (typeof body.email !== "string" || body.email.length > 254 || !EMAIL.test(body.email)) {
		return Response.json({ ok: false, error: "invalid email" }, { status: 400 });
	}
	return Response.json({ ok: true, stub: true }, { status: 202 });
};
