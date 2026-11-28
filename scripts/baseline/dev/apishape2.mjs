import { bh, pubId } from "../lib/beehiiv.mjs";
const P = `/publications/${pubId()}`;
const r = await bh(`${P}/posts`, { limit: 2, status: "confirmed", expand: ["free_email_content"] });
console.log(JSON.stringify(r).slice(0, 600));
const r2 = await bh(`${P}/posts`, { limit: 2, status: "confirmed", expand: "free_email_content" });
console.log(JSON.stringify(Object.keys(r2)), r2.data && Array.isArray(r2.data) ? Object.keys(r2.data[0]) : JSON.stringify(r2).slice(0,300));
