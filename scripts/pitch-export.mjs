// F-39: /pitch screenshots (1280x720 EN/TR, 390 full page), the video-recorder scroll checks and the PDF (docs/Float402-pitch-deck.pdf).
// usage: node scripts/pitch-export.mjs <baseUrl> <outDir> [pdfPath|-] [only=s1,s2|-] [langs=en,tr] [pdfLang=en]
// Needs next build && next start.
// playwright-core comes from %LOCALAPPDATA%/float402-video-tools/node_modules (not a repo dependency).
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
const require = createRequire(process.env.LOCALAPPDATA.replace(/\\/g, "/") + "/float402-video-tools/node_modules/");
const { chromium } = require("playwright-core");

const [base, out, pdf, onlyArg, langsArg, pdfLang = "en"] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const only = onlyArg && onlyArg !== "-" ? onlyArg.split(",") : null;
const langs = langsArg ? langsArg.split(",") : ["en", "tr"];
const ids = Array.from({ length: 11 }, (_, i) => `s${i + 1}`);

let browser;
try { browser = await chromium.launch({ channel: "chrome", headless: true }); }
catch { browser = await chromium.launch({ channel: "msedge", headless: true }); }

const report = [];
for (const lang of langs) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  await page.goto(`${base}/pitch?lang=${lang}`, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(600);
  for (const id of ids) {
    if (only && !only.includes(id)) continue;
    await page.evaluate((id) => document.getElementById(id).scrollIntoView({ behavior: "instant", block: "start" }), id);
    await page.waitForTimeout(250);
    const info = await page.evaluate((id) => {
      const sec = document.getElementById(id);
      const frame = sec.firstElementChild;
      const fr = frame.getBoundingClientRect();
      const bad = [];
      for (const el of frame.querySelectorAll("*")) {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        if (r.right > fr.right + 1 || r.bottom > fr.bottom + 1 || r.left < fr.left - 1 || r.top < fr.top - 1) bad.push(`${el.tagName}.${(el.className && el.className.baseVal === undefined ? el.className : "").toString().slice(0, 30)} ${Math.round(r.right - fr.right)},${Math.round(r.bottom - fr.bottom)}`);
        if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== "visible" && el.clientWidth) bad.push(`scrollX ${el.tagName}.${String(el.className).slice(0, 30)}`);
      }
      // text overlapping the slide footer mark
      const mark = frame.querySelector("footer").getBoundingClientRect();
      let lowest = 0;
      for (const el of frame.children) if (el.tagName !== "FOOTER") lowest = Math.max(lowest, el.getBoundingClientRect().bottom);
      const fs = [...frame.querySelectorAll("p,li,h2,h3,dd,dt,span,b,small")].filter((e) => e.childNodes.length && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())).map((e) => parseFloat(getComputedStyle(e).fontSize));
      return { top: Math.round(sec.getBoundingClientRect().top), bad: bad.slice(0, 8), gapToMark: Math.round(mark.top - lowest), minFont: Math.min(...fs), docW: document.documentElement.scrollWidth };
    }, id);
    report.push({ lang, id, ...info });
    await page.screenshot({ path: `${out}/${lang}-${id}.png` });
  }
  await ctx.close();
}
for (const lang of only ? [] : langs) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.goto(`${base}/pitch?lang=${lang}`, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
  const w = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  report.push({ lang, id: "mobile", ...w });
  await page.screenshot({ path: `${out}/${lang}-mobile-390.png`, fullPage: true });
  await ctx.close();
}
// the video tool's way: smooth scroll to #s4 and #s6, and goto /pitch#s6
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  await page.goto(`${base}/pitch?lang=en`, { waitUntil: "networkidle" });
  await page.waitForTimeout(400);
  await page.evaluate(() => document.querySelector("#s4").scrollIntoView({ behavior: "smooth" }));
  await page.waitForTimeout(1500);
  const a = await page.evaluate(() => document.querySelector("#s4").getBoundingClientRect().top);
  await page.evaluate(() => { const el = document.querySelector("#s6"); window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY, behavior: "smooth" }); });
  await page.waitForTimeout(1500);
  const b = await page.evaluate(() => document.querySelector("#s6").getBoundingClientRect().top);
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(1200);
  const k = await page.evaluate(() => document.querySelector("#s7").getBoundingClientRect().top);
  await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(1200);
  const k2 = await page.evaluate(() => document.querySelector("#s6").getBoundingClientRect().top);
  const page2 = await ctx.newPage();
  await page2.goto(`${base}/pitch#s6`, { waitUntil: "networkidle" });
  await page2.waitForTimeout(1200);
  const c = await page2.evaluate(() => document.querySelector("#s6").getBoundingClientRect().top);
  report.push({ id: "video", s4_scrollIntoView_top: a, s6_scrollTo_top: b, arrowRight_s7_top: k, arrowLeft_s6_top: k2, goto_hash_s6_top: c });
  if (pdf && pdf !== "-") {
    await page.goto(`${base}/pitch?lang=${pdfLang}`, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(500);
    await page.emulateMedia({ media: "print" });
    await page.pdf({ path: pdf, width: "1280px", height: "720px", printBackground: true, preferCSSPageSize: true, margin: { top: 0, right: 0, bottom: 0, left: 0 } });
    report.push({ id: "pdf", path: pdf });
  }
  await ctx.close();
}
await browser.close();
for (const r of report) console.log(JSON.stringify(r));
