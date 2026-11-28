import { launch, newContext, netLog } from "../lib/browser.mjs";
import { renderOne } from "../steps/render.mjs";
import * as cheerio from "cheerio"; import { writeFileSync } from "node:fs";
const { browser, ua } = await launch(); console.log("UA", ua);
const ctx = await newContext(browser, ua);
for (const p of process.argv.slice(2)) {
  const r = await renderOne(ctx, p);
  writeFileSync(process.env.TMPDIR + "/r" + p.replace(/\W/g,"_") + ".html", r.html);
  const $ = cheerio.load(r.html);
  console.log(p, r.status, "popups", r.popups, "xhr", r.xhr.slice(0,10));
  const kr = $('h3:contains("Keep Reading")').parent();
  console.log(" keep reading links", kr.find('a').map((i,e)=>$(e).attr('href')).get().slice(0,8));
  console.log(" h3s", $('h3').map((i,e)=>$(e).text().trim()).get().slice(0,30).join(" | "));
}
console.log("blocked", [...netLog.blocked], "live", netLog.siteLive);
await browser.close();
