import type { Metadata } from "next";

export const metadata: Metadata = { title: "Outcomia | Design system" };

/** Swatches read their colour from theme.css through var(), so this page never
 * copies a value: a token change shows up here on its own. */
const palette = [
  {
    group: "Surfaces",
    tokens: [
      ["--bg", "Page"],
      ["--surface-0", "Inset"],
      ["--surface-1", "Panel"],
      ["--surface-2", "Raised"],
    ],
  },
  {
    group: "Text and rules",
    tokens: [
      ["--ink", "Text"],
      ["--muted", "Secondary"],
      ["--faint", "Tertiary"],
      ["--line", "Hairline"],
      ["--line-strong", "Control border"],
    ],
  },
  {
    group: "Accent",
    tokens: [
      ["--accent", "Signal"],
      ["--accent-strong", "Accent hover"],
    ],
  },
  {
    group: "Outcomes",
    tokens: [
      ["--yes", "YES"],
      ["--no", "NO"],
      ["--warn", "Warning"],
      ["--multi", "Multi-outcome"],
    ],
  },
] as const;

/** Outcome hues are channel triplets, so they render through rgb(). */
const hues = [1, 2, 3, 4, 5, 6] as const;

const faces = [
  {
    face: "display",
    name: "Instrument Serif",
    role: "Page titles and display headlines",
    token: "--font-display",
    sample: "Call it. Send it.",
  },
  {
    face: "sans",
    name: "Instrument Sans",
    role: "Interface text, labels and buttons",
    token: "--font-sans",
    sample: "Place order · Positions · Rules",
  },
  {
    face: "mono",
    name: "Geist Mono",
    role: "Prices, odds, balances and countdowns",
    token: "--font-mono",
    sample: "0.62 · 1,250.00 USDC",
  },
] as const;

const scale = [
  ["--text-h1", "Page title", 400, "display"],
  ["--text-h2", "Section title", 600, "sans"],
  ["--text-h3", "Group title", 600, "sans"],
  ["--text-body", "Body text keeps a calm 1.55 line height.", 400, "sans"],
  ["--text-small", "Labels and meta", 400, "sans"],
] as const;

const radii = [
  ["--radius-xs", "4px · tags, micro badges, chart chips"],
  ["--radius-sm", "6px · buttons, inputs, selects"],
  ["--radius-md", "10px · cards, rows, list items"],
  ["--radius-lg", "16px · panels, dialogs, hero blocks"],
  ["--radius-pill", "Live and status dots with text only"],
] as const;

const motion = [
  ["--dur-fast", "fast", "120ms · hover, focus and colour"],
  ["--dur-base", "base", "200ms · card lift and popovers"],
  ["--dur-slow", "slow", "360ms · reveals and page entry"],
] as const;

/** Living reference for the design system in docs/frontend.md: every token and primitive. */
export default function DesignPage() {
  return (
    <main className="ui-page ui-standalone">
      <header className="ui-page-head">
        <div>
          <p className="ui-eyebrow">Design system</p>
          <h1 className="ui-title">Outcomia, dark first</h1>
          <p className="ui-lead">
            Tokens and primitives every page composes. Source of truth:
            docs/frontend.md.
          </p>
        </div>
        <div className="ui-actions">
          <button className="ui-btn">Secondary</button>
          <button className="ui-btn ui-btn-primary">Primary action</button>
        </div>
      </header>

      <section className="ui-section">
        <div className="ui-section-head">
          <h2>Color</h2>
          <span className="ui-badge">AA checked</span>
        </div>
        {palette.map(({ group, tokens }) => (
          <div key={group}>
            <p className="design-group">{group}</p>
            <div className="ui-grid design-swatches">
              {tokens.map(([token, label]) => (
                <div key={token} className="design-swatch">
                  <span style={{ background: `var(${token})` }} />
                  <strong>{label}</strong>
                  <code className="ui-num">{token}</code>
                </div>
              ))}
            </div>
          </div>
        ))}
        <p className="design-group">Outcome hues</p>
        <div className="ui-grid design-swatches">
          {hues.map((n) => (
            <div key={n} className="design-swatch">
              <span style={{ background: `rgb(var(--hue-${n}-rgb))` }} />
              <strong>Hue {n}</strong>
              <code className="ui-num">{`--hue-${n}-rgb`}</code>
            </div>
          ))}
        </div>
      </section>

      <section className="ui-section">
        <div className="ui-section-head">
          <h2>Typefaces</h2>
        </div>
        <p className="design-display">Every outcome.</p>
        <ul className="ui-list">
          {faces.map((f) => (
            <li key={f.token} className="ui-row design-face" data-face={f.face}>
              <div>
                <p className="ui-row-title">{f.name}</p>
                <p className="ui-row-meta">{f.role}</p>
              </div>
              <span className="design-face-sample">{f.sample}</span>
              <code className="ui-num ui-row-meta">{f.token}</code>
            </li>
          ))}
        </ul>
      </section>

      <section className="ui-section">
        <div className="ui-section-head">
          <h2>Type scale</h2>
        </div>
        <ul className="ui-list">
          {scale.map(([token, sample, weight, face]) => (
            <li key={token} className="ui-row">
              <span
                className="design-scale-sample"
                data-face={face}
                style={{ fontSize: `var(${token})`, fontWeight: weight }}
              >
                {sample}
              </span>
              <code className="ui-num ui-row-meta">{token}</code>
            </li>
          ))}
          <li className="ui-row">
            <span className="ui-eyebrow">Eyebrow and table header</span>
            <code className="ui-num ui-row-meta">.ui-eyebrow</code>
          </li>
          <li className="ui-row">
            <span className="ui-num">0.62 · 1,250.00 USDC</span>
            <code className="ui-num ui-row-meta">.ui-num</code>
          </li>
        </ul>
      </section>

      <section className="ui-section">
        <div className="ui-section-head">
          <h2>Radius by role</h2>
        </div>
        <div className="design-radii">
          {radii.map(([token, role]) => (
            <div key={token} className="design-radius">
              <span style={{ borderRadius: `var(${token})` }} />
              <code>{token}</code>
              <small>{role}</small>
            </div>
          ))}
        </div>
      </section>

      <section className="ui-section">
        <div className="ui-section-head">
          <h2>Motion</h2>
        </div>
        <ul className="ui-list">
          {motion.map(([token, dur, role]) => (
            <li key={token} className="ui-row design-motion-row" data-dur={dur}>
              <div>
                <p className="ui-row-title">
                  <code>{token}</code>
                </p>
                <p className="ui-row-meta">{role}</p>
              </div>
              <span className="design-motion-track">
                <span className="design-motion-bar" />
              </span>
            </li>
          ))}
        </ul>
        <p className="ui-row-meta">
          Easing is --ease-out: crisp, no bounce. Hover a row to feel its duration.
        </p>
      </section>

      <section className="ui-section">
        <div className="ui-section-head">
          <h2>Page anatomy</h2>
        </div>
        <div className="ui-split">
          <div>
            <div className="ui-tabs" role="tablist">
              <button role="tab" aria-selected="true">
                Trade
              </button>
              <button role="tab" aria-selected="false">
                Positions
              </button>
              <button role="tab" aria-selected="false">
                Rules
              </button>
            </div>
            <ul className="ui-list" style={{ marginTop: 24 }}>
              {["Open", "Review period", "Finalized"].map((state, i) => (
                <li key={state}>
                  <a className="ui-row" href="#anatomy">
                    <div>
                      <p className="ui-row-title">Example market row {i + 1}</p>
                      <p className="ui-row-meta">USDC · closes in 3 days</p>
                    </div>
                    <span
                      className={`ui-badge ${i === 0 ? "ui-badge-accent" : i === 1 ? "ui-badge-warn" : ""}`}
                    >
                      {state}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
            <dl className="ui-dl" style={{ marginTop: 32 }}>
              <dt>Collateral</dt>
              <dd>USDC</dd>
              <dt>Closes</dt>
              <dd className="ui-num">2026-12-31 18:00 UTC</dd>
              <dt>Resolver</dt>
              <dd>Independent, with a review period</dd>
            </dl>
          </div>
          <aside id="anatomy">
            <div className="ui-card ui-card-accent">
              <h3 className="ui-h3">Ticket</h3>
              <div className="design-stack">
                <div className="design-pair">
                  <button className="ui-btn ui-btn-yes">YES 0.62</button>
                  <button className="ui-btn ui-btn-no">NO 0.38</button>
                </div>
                <label className="ui-field">
                  <span>Contracts</span>
                  <input className="ui-input ui-num" defaultValue="100" />
                </label>
                <label className="ui-field">
                  <span>Order type</span>
                  <select className="ui-select" defaultValue="limit">
                    <option value="limit">Limit</option>
                    <option value="market">Best price</option>
                  </select>
                </label>
                <div className="ui-stat">
                  <span>Payout if YES</span>
                  <strong>100.00</strong>
                </div>
                <button className="ui-btn ui-btn-primary ui-btn-block">
                  Place order
                </button>
              </div>
            </div>
          </aside>
        </div>
      </section>

      <section className="ui-section">
        <div className="ui-section-head">
          <h2>Controls</h2>
        </div>
        <div className="design-stack">
          <div className="ui-actions">
            <button className="ui-btn ui-btn-primary">Primary</button>
            <button className="ui-btn">Secondary</button>
            <button className="ui-btn ui-btn-sm">Compact</button>
            <button className="ui-btn" disabled>
              Disabled
            </button>
          </div>
          <div className="design-pair">
            <button className="ui-btn ui-btn-yes" aria-pressed="true">
              YES selected
            </button>
            <button className="ui-btn ui-btn-no" aria-pressed="true">
              NO selected
            </button>
          </div>
          <label className="ui-field">
            <span>Search markets</span>
            <input className="ui-input" placeholder="Type a market" />
          </label>
        </div>
      </section>

      <section className="ui-section">
        <div className="ui-section-head">
          <h2>States</h2>
        </div>
        <div className="design-stack">
          <div className="ui-actions">
            <span className="ui-badge">Neutral</span>
            <span className="ui-badge ui-badge-accent">Live</span>
            <span className="ui-badge ui-badge-yes">YES won</span>
            <span className="ui-badge ui-badge-no">NO won</span>
            <span className="ui-badge ui-badge-warn">Review</span>
          </div>
          <p className="ui-notice">Transaction confirmed.</p>
          <p className="ui-notice" role="alert">
            The book could not be read. Retry before trading.
          </p>
          <div className="ui-empty">No markets yet.</div>
        </div>
      </section>
    </main>
  );
}
