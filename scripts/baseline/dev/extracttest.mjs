import { readJson } from "../lib/common.mjs";
import { buildRecord } from "../steps/extract.mjs";
import { saveIndex } from "../lib/phash.mjs";
const urls = readJson("baseline/urls.json").urls;
for (const p of process.argv.slice(2)) {
  const r = await buildRecord(urls.find((u) => u.path === p));
  console.log(p, JSON.stringify({ title: r.head.title, canon: r.head.canonical, og: Object.keys(r.head.og), art: r.head.article, ld: r.json_ld.map(j=>j['@type']), words: r.main.word_count, text0: r.main.text.slice(0,150), textEnd: r.main.text.slice(-200), heads: r.headings.length, imgs: r.images.slice(0,2), counts: r.counts, embeds: r.embeds, tables: r.tables.map(t=>t.length), post: r.post && {...r.post, keep_reading: r.post.keep_reading && {...r.post.keep_reading, cards: r.post.keep_reading.cards.length}}, cards: r.cards?.length, linkRegions: r.links.reduce((o,l)=>(o[l.region]=(o[l.region]||0)+1,o),{}) }, null, 1).slice(0, 4000));
}
saveIndex();
