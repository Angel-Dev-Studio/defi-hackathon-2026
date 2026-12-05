// Üretim: node scripts/sunum-sablon.mjs
// Canlı panel görüntüsünü yenilemek için: node scripts/sunum-sablon.mjs --refresh-panel
import { createRequire } from "node:module";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const source = join(root, "scripts", "sunum-sablon");
const panelPath = join(source, "panel.png");
const panelUrl = "https://float402.vercel.app/panel?lang=tr";
const output = join(root, "docs", "sunum");
const pdfPath = join(root, "docs", "Float402-sunum-TR.pdf");
const size = { width: 1920, height: 1080 };

function loadChromium() {
  const candidates = ["playwright", "playwright-core", "../web/node_modules/playwright", "../web/node_modules/playwright-core"];
  if (process.env.LOCALAPPDATA) {
    candidates.push(join(process.env.LOCALAPPDATA, "float402-video-tools/node_modules/playwright-core"));
  }

  for (const name of candidates) {
    try {
      return require(name).chromium;
    } catch (error) {
      if (error.code !== "MODULE_NOT_FOUND") throw error;
    }
  }
  throw new Error("Playwright gerekli. 'npm.cmd install --no-save --package-lock=false playwright' komutunu web klasöründe çalıştırın.");
}

async function launchChromium() {
  const chromium = loadChromium();
  const errors = [];
  for (const channel of ["chrome", "msedge", undefined]) {
    try {
      return await chromium.launch({ channel, headless: true });
    } catch (error) {
      errors.push(error);
    }
  }
  throw new AggregateError(errors, "Chromium başlatılamadı");
}

async function capturePanel(browser) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: "tr-TR" });
  try {
    const response = await page.goto(panelUrl, { waitUntil: "domcontentloaded", timeout: 35_000 });
    if (!response?.ok()) throw new Error(`Panel HTTP ${response?.status()} döndürdü`);
    await page.evaluate(() => document.fonts.ready);
    await page.getByRole("heading", { name: /Ajanların harcar/i }).waitFor({ timeout: 20_000 });
    await page.getByText(/Reading Fuji|Fuji okunuyor/i).first().waitFor({ state: "hidden", timeout: 25_000 });
    await page.getByText(/^0xDE7E…F51D$/i).first().waitFor({ timeout: 20_000 });
    console.log(`Panel: ${page.url()} · 1440 × 900 · HTTP ${response.status()}`);
    await mkdir(source, { recursive: true });
    const png = await page.screenshot({ animations: "disabled" });
    await writeFile(panelPath, png);
  } finally {
    await page.close();
  }
}

async function checkLayout(page) {
  const results = await page.locator(".slide").evaluateAll((slides, size) => slides.map((slide) => {
    const bounds = slide.getBoundingClientRect();
    const offenders = [];
    if (bounds.width !== size.width || bounds.height !== size.height) offenders.push("slayt boyutu");

    for (const element of slide.querySelectorAll("*")) {
      const rect = element.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (rect.x < bounds.x - 1 || rect.right > bounds.right + 1 || rect.y < bounds.y - 1 || rect.bottom > bounds.bottom + 1) {
        offenders.push(`${element.tagName}.${element.className} slayt dışına taşıyor`);
      }

      if (element.clientWidth && element.scrollWidth > element.clientWidth + 1) {
        offenders.push(`${element.tagName}.${element.className} yatay taşıyor`);
      }
      const hasText = [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
      if (hasText && parseFloat(getComputedStyle(element).fontSize) < 22) {
        offenders.push(`${element.tagName}.${element.className} 22 pikselden küçük`);
      }
    }

    // Top-level regions include absolute-positioned elements such as the live
    // screenshot and footer. Measure whether any of their boxes cross.
    const regions = [...slide.children].map((element) => ({ name: element.className || element.tagName, rect: element.getBoundingClientRect() }));
    for (let index = 0; index < regions.length; index++) {
      const { name, rect } = regions[index];
      for (const next of regions.slice(index + 1)) {
        const horizontal = Math.min(rect.right, next.rect.right) - Math.max(rect.left, next.rect.left);
        const vertical = Math.min(rect.bottom, next.rect.bottom) - Math.max(rect.top, next.rect.top);
        if (horizontal > 2 && vertical > 2) offenders.push(`${name} ve ${next.name} çakışıyor`);
      }
    }
    return { title: slide.querySelector("h1, h2").textContent.trim(), offenders };
  }), size);

  if (results.length < 10) throw new Error(`En az 10 slayt beklenir, bulunan ${results.length}`);
  const failed = results.map((result, index) => ({ ...result, index: index + 1 })).filter((result) => result.offenders.length);
  if (failed.length) {
    const message = failed.map((result) => `#${result.index} ${result.title}: ${[...new Set(result.offenders)].join(", ")}`).join(String.fromCharCode(10));
    if (process.env.SUNUM_SOFT) console.log(message);
    else throw new Error(message);
  }
  console.log(`Yerleşim: ${results.length} slayt, taşma veya çakışma yok, metin en az 22 px.`);
}

async function exportDeck(browser) {
  // Referans zeminleri ve kaydedilen canlı panel kareyi yerelden yükler.

  const page = await browser.newPage({ viewport: size, deviceScaleFactor: 1 });
  try {
    await page.goto(pathToFileURL(join(source, "slaytlar.html")).href);
    await page.evaluate(async () => {
      await Promise.all([...document.images].map((image) => image.decode()));
      const fonts = await document.fonts.load('620 72px Inter', "Önce Çözüm İstanbul");
      if (!fonts.length) throw new Error("Sunum yazı tipi yüklenemedi.");
    });
    await checkLayout(page);
    await mkdir(output, { recursive: true });
    const slides = page.locator(".slide");
    const count = await slides.count();
    for (const old of await readdir(output)) if (/^slayt-\d+\.png$/.test(old)) await rm(join(output, old));
    for (let index = 0; index < count; index++) {
      const name = `slayt-${String(index + 1).padStart(2, "0")}.png`;
      await slides.nth(index).screenshot({ path: join(output, name), animations: "disabled" });
    }
    await page.pdf({ path: pdfPath, printBackground: true, preferCSSPageSize: true });
    console.log(`Çıktı: docs/sunum içinde ${count} PNG (1920 × 1080), docs/Float402-sunum-TR.pdf.`);
  } finally {
    await page.close();
  }
}

const browser = await launchChromium();
try {
  if (process.argv.includes("--refresh-panel")) await capturePanel(browser);
  await exportDeck(browser);
} finally {
  await browser.close();
}
