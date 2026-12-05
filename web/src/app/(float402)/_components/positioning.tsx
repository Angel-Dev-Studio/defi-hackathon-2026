"use client";

// F-20's positioning, redrawn for F-24 as a clean quadrant (hazirlik/rekabet-grafik-ornek.png): two axes crossing in the
// middle with arrow heads and end labels, faint quadrant titles in the corners, one round marker per product with its name
// and its two levels underneath. The levels and sources are F-20's (lib/float402/competitors.ts), unchanged: three discrete
// levels per axis, evenly spaced, so the axes cross at level 1. Products in one cell sit side by side (placeCell).
// An unverified entry (none today) gets a dashed hollow marker. The sources list is an accordion under the chart.
import { useState } from "react";
import { AXIS_LEVELS, COMPETITORS, SELF_ID, inCell, type Position } from "@/lib/float402/competitors";
import { placeCell } from "@/lib/float402/landing";
import { useI18n } from "./i18n";
import { c, Ext, Mark } from "./ui";

const Y_KEY = ["pos.y0", "pos.y1", "pos.y2"] as const;
const X_KEY = ["pos.x0", "pos.x1", "pos.x2"] as const;
const ROWS = [2, 1, 0] as const; // reading order: top row first
/** Monograms (no brand logo files); Float402 uses its own mark. */
const MONO: Record<string, string> = { coinbase: "CB", circle: "Ci", nevermined: "NM", skyfire: "SF", t54: "t54", morpho: "M" };

/** "developers.circle.com/…/custom-policies": host plus the last path segment, short enough to wrap on a phone. */
function linkText(url: string): string {
  const u = new URL(url);
  const host = u.hostname.replace(/^www\./, "");
  const parts = u.pathname.split("/").filter(Boolean);
  if (!parts.length) return host;
  return parts.length === 1 ? `${host}/${parts[0]}` : `${host}/…/${parts[parts.length - 1]}`;
}

function Marker({ p, left, top, flip }: { p: Position; left: number; top: number; flip: boolean }) {
  const { t } = useI18n();
  const self = p.id === SELF_ID;
  return (
    <span className={c("q-pt", self && "self", !p.verified && "hollow", flip && "flip")} data-id={p.id} style={{ left: `${left}%`, top: `${top}%` }}>
      <span className={c("q-ic")}>{self ? <Mark /> : MONO[p.id] ?? p.name.slice(0, 2)}</span>
      <b className={c("q-name")}>{p.name}</b>
      <span className={c("q-score")}>{p.verified ? t("pos.score", { y: p.y, x: p.x }) : t("pos.unverified")}</span>
    </span>
  );
}

/** The quadrant itself (axes, corner titles, one marker per product), shared by the home page and the /pitch deck (F-39).
 *  `plot` overrides the plot row height (the deck fits it into one 720 px slide). */
export function Quadrant({ labelledBy, plot }: { labelledBy: string; plot?: string }) {
  const { t } = useI18n();
  const ordered = ROWS.flatMap((y) => [...AXIS_LEVELS].reverse().flatMap((x) => inCell(x, y)));
  const placed = ROWS.flatMap((y) => AXIS_LEVELS.flatMap((x) => {
    const cell = inCell(x, y);
    // in a crowded cell every second product carries its labels above the marker, so neighbours never collide
    return placeCell(x, y, cell.map((p) => p.id)).map((pt, k) => ({ ...pt, p: cell[k], flip: k % 2 === 1 }));
  }));
  const aria = t("pos.chart", {
    list: ordered.map((p) => t(p.verified ? "pos.item" : "pos.itemUnverified", { name: p.name, y: t(Y_KEY[p.y]), x: t(X_KEY[p.x]) })).join("; "),
  });
  return (
    <div className={c("q-scroll")} tabIndex={0} role="region" aria-labelledby={labelledBy}>
      <div className={c("q-grid")} style={plot ? { gridTemplateRows: `auto ${plot} auto auto` } : undefined}>
        <span className={c("q-end", "q-up")} aria-hidden="true">▲ {t("pos.endUp")}</span>
        <span className={c("q-end", "q-left")} aria-hidden="true">◀ {t("pos.endLeft")}</span>
        <div className={c("q-plot")} role="img" aria-label={aria}>
          <span className={c("q-tint")} aria-hidden="true" />
          <i className={c("q-ax", "q-ax-x")} aria-hidden="true" />
          <i className={c("q-ax", "q-ax-y")} aria-hidden="true" />
          <span className={c("q-q", "q-tl")} aria-hidden="true">{t("pos.qTL")}</span>
          <span className={c("q-q", "q-tr")} aria-hidden="true">{t("pos.qTR")}</span>
          <span className={c("q-q", "q-bl")} aria-hidden="true">{t("pos.qBL")}</span>
          <span className={c("q-q", "q-br")} aria-hidden="true">{t("pos.qBR")}</span>
          {placed.map(({ id, left, top, p, flip }) => <Marker key={id} p={p} left={left} top={top} flip={flip} />)}
        </div>
        <span className={c("q-end", "q-right")} aria-hidden="true">{t("pos.endRight")} ▶</span>
        <span className={c("q-end", "q-down")} aria-hidden="true">▼ {t("pos.endDown")}</span>
        <div className={c("q-ticks")} aria-hidden="true">
          {AXIS_LEVELS.map((x) => <span key={x}><b>{x}</b> {t(X_KEY[x])}</span>)}
        </div>
      </div>
    </div>
  );
}

export function Positioning() {
  const { t, lang } = useI18n();
  const ordered = ROWS.flatMap((y) => [...AXIS_LEVELS].reverse().flatMap((x) => inCell(x, y)));
  const hollow = COMPETITORS.some((p) => !p.verified);
  // F-29: every row starts closed (native <details>, works without JS); the button drives them all.
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const allOpen = ordered.every((p) => open[p.id]);

  return (
    <section id="positioning" className={c("sec", "sec-pos")} aria-labelledby="pos-title" data-beat-key="positioning">
      <figure className={c("q-card")}>
        <div className={c("q-head")}>
          <div>
            <p className={c("kicker")}>{t("pos.title")}</p>
            <h2 id="pos-title" className={c("sec-title")}>{t("pos.headline")}</h2>
            <p className={c("sec-lede")}>{t("pos.lede")}</p>
          </div>
          <span className={c("q-tag")}>{t("pos.tag")}</span>
        </div>

        <p className={c("q-swipe")} aria-hidden="true">{t("pos.swipe")} →</p>
        <Quadrant labelledBy="pos-title" />

        <figcaption className={c("q-foot")}>
          {t("pos.levels")} {t("pos.foot")}
          {hollow ? <> {t("pos.hollow")}</> : null}
        </figcaption>
      </figure>

      <div className={c("q-src")}>
        <div className={c("q-src-top")}>
          <h3>{t("pos.sources")}</h3>
          <button type="button" className={c("q-all")} aria-controls={ordered.map((p) => `src-${p.id}`).join(" ")} onClick={() => setOpen(allOpen ? {} : Object.fromEntries(ordered.map((p) => [p.id, true])))}>
            {t(allOpen ? "pos.collapseAll" : "pos.expandAll")}
            <i className={c("q-all-chev", allOpen && "up")} aria-hidden="true" />
          </button>
        </div>
        <ul>
          {ordered.map((p) => (
            <li key={p.id} className={c(p.id === SELF_ID && "self")}>
              <details id={`src-${p.id}`} open={!!open[p.id]} onToggle={(e) => { const o = e.currentTarget.open; setOpen((m) => (!!m[p.id] === o ? m : { ...m, [p.id]: o })); }}>
                <summary className={c("q-src-h")}>
                  <b>{p.name}</b>
                  {p.verified ? null : <span className={c("chip", "chip-line")}>{t("pos.unverified")}</span>}
                  <i className={c("q-chev")} aria-hidden="true" />
                </summary>
                <div className={c("q-src-body")}>
                  <p><span className={c("pos-k")}>{t("pos.rule")}:</span> {p.reason.y[lang]}</p>
                  <p><span className={c("pos-k")}>{t("pos.money")}:</span> {p.reason.x[lang]}</p>
                  {p.unverified ? <p><span className={c("pos-k")}>{t("pos.why")}</span> {p.unverified[lang]}</p> : null}
                  <p className={c("pos-links")}>
                    {p.sources.map((s) => <Ext key={s.url} href={s.url}>{linkText(s.url)}</Ext>)}
                  </p>
                </div>
              </details>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
