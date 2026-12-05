"use client";

// F-20: "Where Float402 sits". A 3x3 grid on two checkable axes (lib/float402/competitors.ts), pure CSS, no chart library.
// Dots in a cell stack as a list, so labels never overlap at 390 px; every dot is the same size. The list under the chart
// carries each position's reason and source links, so a judge can check it.
import { AXIS_LEVELS, COMPETITORS, SELF_ID, inCell, type Level, type Position } from "@/lib/float402/competitors";
import { useI18n } from "./i18n";
import { c, Ext } from "./ui";

const Y_KEY = ["pos.y0", "pos.y1", "pos.y2"] as const;
const X_KEY = ["pos.x0", "pos.x1", "pos.x2"] as const;
const ROWS: Level[] = [2, 1, 0]; // top row = on chain

/** "developers.circle.com/…/custom-policies": host plus the last path segment, short enough to wrap on a phone. */
function linkText(url: string): string {
  const u = new URL(url);
  const host = u.hostname.replace(/^www\./, "");
  const parts = u.pathname.split("/").filter(Boolean);
  if (!parts.length) return host;
  return parts.length === 1 ? `${host}/${parts[0]}` : `${host}/…/${parts[parts.length - 1]}`;
}

function Dot({ p }: { p: Position }) {
  const self = p.id === SELF_ID;
  return (
    <span className={c("pos-pt", self && "self", !p.verified && "hollow")}>
      <span className={c("pos-dot")} />
      <span className={c("pos-name")}>{p.name}</span>
    </span>
  );
}

export function Positioning() {
  const { t, lang } = useI18n();
  const ordered = [...ROWS].flatMap((y) => [...AXIS_LEVELS].reverse().flatMap((x) => inCell(x, y)));
  const aria = t("pos.chart", {
    list: ordered.map((p) => t(p.verified ? "pos.item" : "pos.itemUnverified", { name: p.name, y: t(Y_KEY[p.y]), x: t(X_KEY[p.x]) })).join("; "),
  });
  const hollow = COMPETITORS.some((p) => !p.verified);

  return (
    <section className={c("pos")} aria-labelledby="pos-title" data-beat-key="positioning">
      <div className={c("pos-head")}>
        <h2 id="pos-title" className={c("pos-title")}>{t("pos.title")}</h2>
        <p className={c("pos-lede")}>{t("pos.lede")}</p>
      </div>

      <div className={c("pos-body")}>
        <figure className={c("pos-card")}>
          <p className={c("pos-axis")} aria-hidden="true"><span>↑</span> {t("pos.yAxis")}</p>
          <div className={c("pos-plot")} role="img" aria-label={aria}>
            <div className={c("pos-yt")}>
              {ROWS.map((y) => <span key={y}>{t(Y_KEY[y])}</span>)}
            </div>
            <div className={c("pos-area")}>
              {ROWS.map((y) => AXIS_LEVELS.map((x) => (
                <div key={`${x}${y}`} className={c("pos-cell")} data-x={x} data-y={y}>
                  {inCell(x, y).map((p) => <Dot key={p.id} p={p} />)}
                </div>
              )))}
            </div>
            <span />
            <div className={c("pos-xt")}>
              {AXIS_LEVELS.map((x) => <span key={x}>{t(X_KEY[x])}</span>)}
            </div>
          </div>
          <p className={c("pos-axis", "pos-axis-x")} aria-hidden="true">{t("pos.xAxis")}{" "}<span>→</span></p>
          <figcaption className={c("pos-foot")}>
            {t("pos.foot")}
            {hollow ? <><br />{t("pos.hollow")}</> : null}
          </figcaption>
        </figure>

        <details className={c("pos-src")}>
          <summary>{t("pos.sources")}</summary>
          <ul>
            {ordered.map((p) => (
              <li key={p.id}>
                <p className={c("pos-src-h")}>
                  <b>{p.name}</b>
                  <span>{t(Y_KEY[p.y])} · {t(X_KEY[p.x])}</span>
                  {p.verified ? null : <span className={c("chip", "chip-line")}>{t("pos.unverified")}</span>}
                </p>
                <p><span className={c("pos-k")}>{t("pos.rule")}:</span> {p.reason.y[lang]}</p>
                <p><span className={c("pos-k")}>{t("pos.money")}:</span> {p.reason.x[lang]}</p>
                {p.unverified ? <p><span className={c("pos-k")}>{t("pos.why")}</span> {p.unverified[lang]}</p> : null}
                <p className={c("pos-links")}>
                  {p.sources.map((s) => <Ext key={s.url} href={s.url}>{linkText(s.url)}</Ext>)}
                </p>
              </li>
            ))}
          </ul>
        </details>
      </div>
    </section>
  );
}
