import * as cheerio from 'cheerio'; import fs from 'node:fs';
const f=process.argv[2]; const $=cheerio.load(fs.readFileSync(f,'utf8'));
$('script,style,svg').remove();
console.log('TITLE',$('title').text());
$('h1,h2,h3,h4').each((i,e)=>console.log(e.tagName, '|', $(e).text().trim().slice(0,90), '|', ($(e).attr('class')||'').slice(0,80)));
const links=new Map(); $('a[href]').each((i,e)=>{const h=$(e).attr('href'); links.set(h,(links.get(h)||'')+' / '+$(e).text().trim().replace(/\s+/g,' ').slice(0,40))});
console.log('LINKS', links.size); for (const [h,t] of links) console.log(h.slice(0,120), '=>', t.slice(0,100));
console.log('BUTTONS'); $('button').each((i,e)=>console.log('btn', $(e).text().trim().slice(0,50)));
