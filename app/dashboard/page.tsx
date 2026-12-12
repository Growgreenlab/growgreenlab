"use client";

/**
 * /dashboard — GrowGreenLab dark dashboard preview (ui-dark-dashboard).
 *
 * Premium dark app shell + stat dashboard inspired by modern trading
 * journals, in GrowGreenLab identity (green brand/positive, lavender
 * secondary, red negative only). Preview-branch proposal: the light
 * platform theme elsewhere is untouched; this page carries its own
 * scoped styles (dashboard.css) and its own dark/light toggle.
 *
 * Every number is real: lib/dashboardData.ts loads the same closed
 * trade set the Trade Journal aggregates, lib/dashboardStats.ts
 * computes the cards. Guests and empty accounts get honest empty
 * states — never fabricated stats.
 */
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import "./dashboard.css";
import BrandLogo from "../../components/BrandLogo";
import { createClient, isSupabaseConfigured } from "../../lib/supabaseClient";
import { fmtPnl } from "../../lib/journal";
import { entitlementSourceLabel } from "../../lib/entitlements";
import { loadDashboardData, type DashboardData } from "../../lib/dashboardData";
import {
  computeDashboardStats, cumulativeEquity, localDateStr,
  type EquityRange,
} from "../../lib/dashboardStats";

/* ---------------- inline SVG icons (stroke, 24 viewBox) ---------------- */
const ICON_PATHS: Record<string, React.ReactNode> = {
  dashboard: (<><rect x="3" y="3" width="8" height="8" rx="2" /><rect x="13" y="3" width="8" height="5" rx="2" /><rect x="13" y="10" width="8" height="11" rx="2" /><rect x="3" y="13" width="8" height="8" rx="2" /></>),
  analytics: (<><path d="M4 20V10" /><path d="M10 20V4" /><path d="M16 20v-7" /><path d="M21 20H3" /></>),
  calendar: (<><rect x="3" y="5" width="18" height="16" rx="3" /><path d="M3 10h18M8 3v4M16 3v4" /></>),
  journal: (<><path d="M6 3h13a1 1 0 0 1 1 1v17l-4-3-4 3-4-3-4 3V4a1 1 0 0 1 2-1Z" /><path d="M9 8h6M9 12h6" /></>),
  playbook: (<><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V4a2 2 0 0 0-2-2H6.5A2.5 2.5 0 0 0 4 4.5v15Z" /><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5" /></>),
  drills: (<><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" fill="currentColor" /></>),
  replay: (<><path d="M3 12a9 9 0 1 0 3-6.7" /><path d="M3 4v5h5" /><path d="M10 9.5v5l4.5-2.5L10 9.5Z" /></>),
  orderflow: (<><path d="M4 5h7M4 9h10M4 13h6M4 17h9" /><path d="M17 15l3 3-3 3" /></>),
  export: (<><path d="M12 3v12M7 10l5 5 5-5" /><path d="M4 19h16" /></>),
  shield: (<><path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-3Z" /><path d="M9 12l2 2 4-4" /></>),
  community: (<><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5" /><circle cx="17.5" cy="9" r="2.8" /><path d="M16.5 15.2c2.4.3 4.3 1.9 5 4.3" /></>),
  trophy: (<><path d="M7 4h10v5a5 5 0 0 1-10 0V4Z" /><path d="M7 5H4a3 3 0 0 0 3 4M17 5h3a3 3 0 0 1-3 4M12 14v3M8.5 21h7M12 17l-2.5 4h5L12 17Z" /></>),
  coach: (<><path d="M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5Z" /><path d="M8.5 11h7M8.5 14.5h4" /></>),
  sessions: (<><path d="M4 6h16M4 12h16M4 18h10" /></>),
  sun: (<><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>),
  moon: (<path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5Z" />),
  logout: (<><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" /><path d="M10 8l-4 4 4 4M6 12h11" /></>),
  login: (<><path d="M9 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h3" /><path d="M14 8l4 4-4 4M18 12H7" /></>),
  menu: (<path d="M4 7h16M4 12h16M4 17h10" />),
  chevron: (<path d="M14 6l-6 6 6 6" />),
  plus: (<path d="M12 5v14M5 12h14" />),
  spark: (<><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z" /><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15Z" /></>),
  check: (<><circle cx="12" cy="12" r="9" /><path d="M8.5 12.5l2.5 2.5 4.5-5" /></>),
};

function Icon({ name, size = 20 }: { name: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {ICON_PATHS[name]}
    </svg>
  );
}

/* ---------------- nav map (real routes only; SOON = not built) ---------------- */
interface NavItem { label: string; icon: string; href: string | null; }
const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: "CORE TRADING",
    items: [
      { label: "Dashboard", icon: "dashboard", href: "/dashboard" },
      { label: "Analytics", icon: "analytics", href: "/journal?tab=analytics" },
      { label: "Calendar", icon: "calendar", href: "/journal?tab=calendar" },
      { label: "Trade Journal", icon: "journal", href: "/journal" },
      { label: "My Sessions", icon: "sessions", href: "/sessions" },
    ],
  },
  {
    group: "STRATEGY & EDGE",
    items: [
      { label: "Playbook", icon: "playbook", href: null },
      { label: "Breakout Drills", icon: "drills", href: "/drills" },
      { label: "Daily Replay", icon: "replay", href: "/replay" },
      { label: "Order Flow", icon: "orderflow", href: null },
      { label: "AI Edge Export", icon: "export", href: "/journal?tab=analytics" },
    ],
  },
  {
    group: "PERFORMANCE & HABIT",
    items: [
      { label: "Psychology Guard", icon: "shield", href: "/replay" },
      { label: "Community", icon: "community", href: "/community" },
      { label: "Leaderboard", icon: "trophy", href: null },
      { label: "Coach", icon: "coach", href: null },
    ],
  },
];

function greetingFor(hour: number): string {
  if (hour < 5) return "Burning the midnight oil";
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

function fmtPct0(n: number | null): string {
  return n == null ? "—" : `${Math.round(n)}%`;
}

function pnlClass(n: number): string {
  return n > 0 ? "dg-pos" : n < 0 ? "dg-neg" : "";
}

/* Semicircular W/BE/L gauge (SVG arcs, proportional segments). */
function DayGauge({ win, be, loss }: { win: number; be: number; loss: number }) {
  const total = win + be + loss;
  const cx = 64, cy = 62, r = 50;
  const arc = (fromFrac: number, toFrac: number) => {
    const a0 = Math.PI * (1 - fromFrac);
    const a1 = Math.PI * (1 - toFrac);
    const x0 = cx + r * Math.cos(a0), y0 = cy - r * Math.sin(a0);
    const x1 = cx + r * Math.cos(a1), y1 = cy - r * Math.sin(a1);
    return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  };
  const segments: { frac: number; color: string }[] = total > 0
    ? [
        { frac: win / total, color: "var(--dg-green)" },
        { frac: be / total, color: "var(--dg-lav)" },
        { frac: loss / total, color: "var(--dg-red)" },
      ]
    : [{ frac: 1, color: "var(--dg-border)" }];
  let acc = 0;
  const GAP = total > 0 ? 0.012 : 0;
  return (
    <svg width="128" height="70" viewBox="0 0 128 70" role="img"
      aria-label={total > 0 ? `${win} winning days, ${be} breakeven days, ${loss} losing days` : "No trading days yet"}>
      {segments.map((s, i) => {
        if (s.frac <= 0) return null;
        const from = acc + (i > 0 ? GAP : 0);
        const to = Math.min(1, acc + s.frac - (i < segments.length - 1 ? GAP : 0));
        acc += s.frac;
        if (to <= from) return null;
        return (
          <path key={i} d={arc(from, to)} fill="none" stroke={s.color}
            strokeWidth="13" strokeLinecap="round" />
        );
      })}
    </svg>
  );
}

/* Cumulative equity curve (lightweight SVG, no chart lib). */
function EquityChart({ points }: { points: { tradeDate: string; cumPnl: number }[] }) {
  const W = 720, H = 230, PAD_L = 8, PAD_R = 14, PAD_T = 16, PAD_B = 24;
  const values = points.map((p) => p.cumPnl);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const span = max - min || 1;
  const x = (i: number) => PAD_L + (points.length === 1 ? (W - PAD_L - PAD_R) / 2 : (i / (points.length - 1)) * (W - PAD_L - PAD_R));
  const y = (v: number) => PAD_T + (1 - (v - min) / span) * (H - PAD_T - PAD_B);
  const line = points.map((p, i) => `${i === 0 ? "M" : "L"} ${x(i).toFixed(1)} ${y(p.cumPnl).toFixed(1)}`).join(" ");
  const area = `${line} L ${x(points.length - 1).toFixed(1)} ${y(0).toFixed(1)} L ${x(0).toFixed(1)} ${y(0).toFixed(1)} Z`;
  const last = points[points.length - 1];
  const stroke = last.cumPnl >= 0 ? "var(--dg-green)" : "var(--dg-red)";
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img"
      aria-label={`Cumulative equity from ${points[0].tradeDate} to ${last.tradeDate}, ending at ${fmtPnl(last.cumPnl)}`}>
      <line x1={PAD_L} x2={W - PAD_R} y1={y(0)} y2={y(0)} stroke="var(--dg-border)" strokeDasharray="4 5" strokeWidth="1" />
      <path d={area} fill={stroke} opacity="0.12" />
      <path d={line} fill="none" stroke={stroke} strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(points.length - 1)} cy={y(last.cumPnl)} r="4.5" fill={stroke} stroke="var(--dg-card)" strokeWidth="2" />
      <text x={PAD_L} y={H - 6} fill="var(--dg-faint)" fontSize="11.5">{points[0].tradeDate}</text>
      <text x={W - PAD_R} y={H - 6} fill="var(--dg-faint)" fontSize="11.5" textAnchor="end">{last.tradeDate}</text>
      <text x={PAD_L} y={12} fill="var(--dg-faint)" fontSize="11.5">High {fmtPnl(max)}</text>
      <text x={W - PAD_R} y={12} fill="var(--dg-faint)" fontSize="11.5" textAnchor="end">Low {fmtPnl(min)}</text>
    </svg>
  );
}

export default function DashboardPage() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [range, setRange] = useState<EquityRange>(90);
  const [promptDismissed, setPromptDismissed] = useState(false);
  // Set on mount so greeting/date use the viewer's local time,
  // never the server's (avoids hydration mismatch).
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    setNow(new Date());
    const saved = window.localStorage.getItem("ggl-dashboard-theme");
    if (saved === "light" || saved === "dark") setTheme(saved);
    let alive = true;
    loadDashboardData().then((d) => { if (alive) setData(d); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setDrawerOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const toggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    window.localStorage.setItem("ggl-dashboard-theme", next);
  };

  const signOut = async () => {
    if (!isSupabaseConfigured()) return;
    await createClient().auth.signOut();
    window.location.href = "/";
  };

  const stats = useMemo(
    () => (data ? computeDashboardStats(data.trades) : null),
    [data],
  );
  const equity = useMemo(
    () => (data ? cumulativeEquity(data.trades, range) : []),
    [data, range],
  );

  const user = data?.user ?? null;
  const firstName = user?.displayName?.trim().split(/\s+/)[0] ?? null;
  const planLabel = data ? entitlementSourceLabel(data.entitlement) : null;
  const isPro = data?.entitlement?.is_pro ?? false;
  const avatarLetter = (firstName ?? user?.email ?? "G").charAt(0).toUpperCase();
  const dateLine = now
    ? now.toLocaleDateString("en-US", {
        weekday: "long", month: "long", day: "numeric", year: "numeric",
      })
    : "";

  /* Smart prompt from real state, priority order. Dismissal is
   * per-day + per-kind in sessionStorage. */
  const prompt = useMemo(() => {
    if (!data || !stats || !user || !now) return null;
    const dow = now.getDay();
    if (data.draftsToReview > 0) {
      return {
        kind: "drafts",
        title: `${data.draftsToReview} Daily Replay draft${data.draftsToReview === 1 ? "" : "s"} waiting for review`,
        body: "Review and finalize them so they land in your journal, analytics and AI Edge export.",
        cta: "Open journal", href: "/journal",
      };
    }
    if (stats.tradeCount === 0) {
      return {
        kind: "first-trade",
        title: "Log your first trade",
        body: "Your dashboard fills in from real journal trades — simulator, Daily Replay and real-market. Add one to see your edge take shape.",
        cta: "Add a trade", href: "/journal?tab=trades&add=1",
      };
    }
    if (dow === 0 || dow === 6) {
      return {
        kind: "weekend-review",
        title: "Weekend review",
        body: "Markets are closed — the perfect time to grade this week's execution, not just its P&L. Check your analytics and journal notes.",
        cta: "Open analytics", href: "/journal?tab=analytics",
      };
    }
    const last = stats.lastTradeDate;
    const daysSince = last
      ? Math.floor((new Date(localDateStr(now)).getTime() - new Date(last).getTime()) / 86400000)
      : null;
    if (daysSince != null && daysSince >= 7) {
      return {
        kind: "journal-nudge",
        title: "No trades logged in over a week",
        body: `Your last journaled trade was ${last}. Consistency is built in the log — run a Daily Replay session or journal your latest trades.`,
        cta: "Daily Replay", href: "/replay",
      };
    }
    return null;
  }, [data, stats, user, now]);

  useEffect(() => {
    if (!prompt || !now) return;
    const key = `ggl-dash-prompt-${localDateStr(now)}-${prompt.kind}`;
    if (window.sessionStorage.getItem(key)) setPromptDismissed(true);
  }, [prompt, now]);

  const dismissPrompt = () => {
    if (prompt && now) {
      window.sessionStorage.setItem(
        `ggl-dash-prompt-${localDateStr(now)}-${prompt.kind}`, "1",
      );
    }
    setPromptDismissed(true);
  };

  const planPct = data && data.planRecorded > 0
    ? Math.round((data.planFollowed / data.planRecorded) * 100)
    : null;

  return (
    <div className="dg-root" data-dash-theme={theme}>
      <div className={`dg-shell${collapsed ? " collapsed" : ""}${drawerOpen ? " drawer-open" : ""}`}>
        <button className="dg-scrim" aria-label="Close menu" onClick={() => setDrawerOpen(false)} />

        {/* ---------- sidebar ---------- */}
        <aside className="dg-sidebar" aria-label="Dashboard navigation">
          <div className="dg-sidebar-brand">
            <Link href="/" aria-label="Grow Green Lab home"><BrandLogo /></Link>
            <button className="dg-collapse-btn" onClick={() => setCollapsed((c) => !c)}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!collapsed}>
              <span style={{ transform: collapsed ? "rotate(180deg)" : undefined, display: "grid" }}>
                <Icon name="chevron" size={16} />
              </span>
            </button>
          </div>

          <div className="dg-account">
            <div className="dg-account-top">
              <div className="dg-avatar" aria-hidden="true">{avatarLetter}</div>
              <div className="dg-account-text" style={{ minWidth: 0 }}>
                <div className="dg-account-name">
                  {user ? (user.displayName ?? user.email) : "Guest"}
                </div>
                <div className="dg-account-sub">
                  {user ? "Primary account · USD" : "Sign in to sync your journal"}
                </div>
              </div>
            </div>
            <div className="dg-plan-row">
              <span className={`dg-plan-chip${isPro ? " pro" : ""}`}>
                {user ? (planLabel ?? "Free") : "GUEST"}
              </span>
              {user && !isPro && <Link className="dg-plan-link" href="/pricing">Upgrade to Pro</Link>}
              {user && isPro && <Link className="dg-plan-link" href="/billing">Manage billing</Link>}
              {!user && <Link className="dg-plan-link" href="/login">Sign in</Link>}
            </div>
          </div>

          <nav className="dg-nav">
            {NAV.map((section) => (
              <div className="dg-nav-group" key={section.group}>
                <div className="dg-nav-label">{section.group}</div>
                {section.items.map((item) =>
                  item.href ? (
                    <Link key={item.label} href={item.href}
                      className={`dg-nav-item${item.href === "/dashboard" ? " active" : ""}`}
                      aria-current={item.href === "/dashboard" ? "page" : undefined}
                      onClick={() => setDrawerOpen(false)}
                      title={collapsed ? item.label : undefined}>
                      <Icon name={item.icon} />
                      <span className="dg-nav-text">{item.label}</span>
                      {item.label === "Trade Journal" && data && data.draftsToReview > 0 && (
                        <span className="dg-nav-count" aria-label={`${data.draftsToReview} drafts to review`}>
                          {data.draftsToReview}
                        </span>
                      )}
                    </Link>
                  ) : (
                    <span key={item.label} className="dg-nav-item soon"
                      title={`${item.label} is coming soon`}
                      aria-label={`${item.label}, coming soon`}>
                      <Icon name={item.icon} />
                      <span className="dg-nav-text">{item.label}</span>
                      <span className="dg-soon-badge">SOON</span>
                    </span>
                  ),
                )}
              </div>
            ))}
          </nav>

          <div className="dg-sidebar-foot">
            <button className="dg-foot-btn" onClick={toggleTheme}
              aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}>
              <Icon name={theme === "dark" ? "sun" : "moon"} size={19} />
              <span className="dg-foot-text">{theme === "dark" ? "Light theme" : "Dark theme"}</span>
              <span className="dg-foot-state">{theme === "dark" ? "DARK" : "LIGHT"}</span>
            </button>
            {user ? (
              <button className="dg-foot-btn" onClick={signOut}>
                <Icon name="logout" size={19} />
                <span className="dg-foot-text">Log out</span>
              </button>
            ) : (
              <Link className="dg-foot-btn" href="/login">
                <Icon name="login" size={19} />
                <span className="dg-foot-text">Sign in</span>
              </Link>
            )}
          </div>
        </aside>

        {/* ---------- main ---------- */}
        <div className="dg-main">
          <header className="dg-topbar">
            <button className="dg-icon-btn dg-hamburger" onClick={() => setDrawerOpen(true)}
              aria-label="Open menu" aria-expanded={drawerOpen}>
              <Icon name="menu" />
            </button>
            <span className="dg-topbar-brand"><BrandLogo /></span>
            <div className="dg-topbar-spacer" />
            <button className="dg-icon-btn" onClick={toggleTheme}
              aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}>
              <Icon name={theme === "dark" ? "sun" : "moon"} size={19} />
            </button>
            <div className="dg-topbar-avatar" aria-hidden="true">{avatarLetter}</div>
          </header>

          <main className="dg-content">
            <div className="dg-greeting">
              <h1>{now ? greetingFor(now.getHours()) : "Welcome back"}{firstName ? `, ${firstName}` : ""}</h1>
              <p>{dateLine}</p>
            </div>

            {data?.error && (
              <div className="dg-error" role="alert">
                Couldn&apos;t load your journal data: {data.error} Your stats below may be
                incomplete — open the <Link href="/journal" style={{ fontWeight: 650 }}>Trade Journal</Link> to check.
              </div>
            )}

            {prompt && !promptDismissed && (
              <section className="dg-prompt" aria-label="Suggested next step">
                <div className="dg-prompt-icon"><Icon name="spark" size={22} /></div>
                <div className="dg-prompt-body">
                  <h2>{prompt.title}</h2>
                  <p>{prompt.body}</p>
                </div>
                <div className="dg-prompt-actions">
                  <Link className="dg-btn primary" href={prompt.href}>{prompt.cta}</Link>
                  <button className="dg-btn ghost" onClick={dismissPrompt}>Skip</button>
                </div>
              </section>
            )}

            {data && !user && (
              <section className="dg-empty-hero">
                <h2>Your trading command center</h2>
                <p>
                  Sign in to see your real journal stats here — net P&amp;L, win rates,
                  best and worst days, and your cumulative equity curve across simulator,
                  Daily Replay and real-market trades.
                </p>
                <div className="dg-empty-actions">
                  <Link className="dg-btn primary" href="/login">Sign in</Link>
                  <Link className="dg-btn" href="/replay">Try Daily Replay</Link>
                  <Link className="dg-btn" href="/drills">Breakout Drills</Link>
                </div>
              </section>
            )}

            <div className="dg-section-head">
              <h2>Dashboard</h2>
              <span className="dg-currency-chip">USD</span>
              <span className="dg-section-note">
                {stats && stats.tradeCount > 0
                  ? `All closed trades · last ${stats.lastTradeDate}`
                  : "All closed trades"}
              </span>
            </div>

            {user && stats && stats.tradeCount > 0 && (
              <div className="dg-banner">
                <Icon name="check" size={21} />
                <span>
                  {planPct != null ? (
                    <>Behavioural audit: you followed your plan on <strong>{planPct}%</strong> of
                    {" "}{data!.planRecorded} graded trades. Execution quality compounds faster than P&amp;L.</>
                  ) : (
                    <>Behavioural audit: grade <strong>followed plan</strong> on your trades in
                    Trade Review and this banner becomes your discipline score.</>
                  )}
                </span>
                <Link href="/journal?tab=review">Open Trade Review</Link>
              </div>
            )}

            {!data || !stats ? (
              <div className="dg-grid" aria-label="Loading your stats">
                {Array.from({ length: 8 }).map((_, i) => <div className="dg-skel" key={i} />)}
              </div>
            ) : (
              <>
                <div className="dg-grid">
                  <div className="dg-card">
                    <div className="dg-card-label">Net P&amp;L</div>
                    <div className={`dg-card-value ${pnlClass(stats.netPnl)}`}>
                      {stats.tradeCount > 0 ? fmtPnl(stats.netPnl) : "$0"}
                    </div>
                    <div className="dg-card-sub">
                      {stats.tradeCount > 0 ? "Realized, all sources" : "No trades yet"}
                    </div>
                  </div>

                  <div className="dg-card">
                    <div className="dg-card-label">
                      Trade win %
                      <span className="dg-count-chip">{stats.tradeCount} trade{stats.tradeCount === 1 ? "" : "s"}</span>
                    </div>
                    <div className="dg-card-value">{fmtPct0(stats.tradeWinPct)}</div>
                    <div className="dg-card-sub">
                      {stats.tradeCount > 0
                        ? `${stats.wins}W · ${stats.losses}L · ${stats.breakevens}BE`
                        : "No Trades"}
                    </div>
                  </div>

                  <div className="dg-card">
                    <div className="dg-card-label">
                      Day win %
                      <span className="dg-count-chip">{stats.tradingDays} day{stats.tradingDays === 1 ? "" : "s"}</span>
                    </div>
                    <div className="dg-gauge-wrap">
                      <DayGauge win={stats.winDays} be={stats.beDays} loss={stats.lossDays} />
                      <div className="dg-gauge-legend">
                        <span><span className="dg-dot" style={{ background: "var(--dg-green)" }} />W <b>{stats.winDays}</b></span>
                        <span><span className="dg-dot" style={{ background: "var(--dg-lav)" }} />BE <b>{stats.beDays}</b></span>
                        <span><span className="dg-dot" style={{ background: "var(--dg-red)" }} />L <b>{stats.lossDays}</b></span>
                        <span style={{ fontWeight: 750, color: "var(--dg-text)", fontSize: 16 }}>{fmtPct0(stats.dayWinPct)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="dg-card">
                    <div className="dg-card-label">Avg win / loss trade</div>
                    <div className="dg-split">
                      <div>
                        <div className="dg-split-label">Avg win</div>
                        <div className="dg-split-value dg-pos">{stats.avgWin != null ? fmtPnl(stats.avgWin) : "—"}</div>
                      </div>
                      <div>
                        <div className="dg-split-label">Avg loss</div>
                        <div className="dg-split-value dg-neg">{stats.avgLoss != null ? fmtPnl(stats.avgLoss) : "—"}</div>
                      </div>
                    </div>
                  </div>

                  <div className="dg-card">
                    <div className="dg-card-label">Best trade</div>
                    {stats.bestTrade ? (
                      <>
                        <div className={`dg-card-value ${pnlClass(stats.bestTrade.pnl)}`}>{fmtPnl(stats.bestTrade.pnl)}</div>
                        <div className="dg-card-sub">{stats.bestTrade.label} · {stats.bestTrade.tradeDate}</div>
                      </>
                    ) : (
                      <>
                        <div className="dg-card-value">No Trades</div>
                        <div className="dg-card-sub">Log a trade to start</div>
                      </>
                    )}
                  </div>

                  <div className="dg-card">
                    <div className="dg-card-label">Worst trade</div>
                    {stats.worstTrade ? (
                      <>
                        <div className={`dg-card-value ${pnlClass(stats.worstTrade.pnl)}`}>{fmtPnl(stats.worstTrade.pnl)}</div>
                        <div className="dg-card-sub">{stats.worstTrade.label} · {stats.worstTrade.tradeDate}</div>
                      </>
                    ) : (
                      <>
                        <div className="dg-card-value">No Trades</div>
                        <div className="dg-card-sub">Log a trade to start</div>
                      </>
                    )}
                  </div>

                  <div className="dg-card">
                    <div className="dg-card-label">Best day</div>
                    {stats.bestDay ? (
                      <>
                        <div className={`dg-card-value ${pnlClass(stats.bestDay.pnl)}`}>{fmtPnl(stats.bestDay.pnl)}</div>
                        <div className="dg-card-sub">{stats.bestDay.label}</div>
                      </>
                    ) : (
                      <>
                        <div className="dg-card-value">No Days</div>
                        <div className="dg-card-sub">No trading days yet</div>
                      </>
                    )}
                  </div>

                  <div className="dg-card">
                    <div className="dg-card-label">Worst day</div>
                    {stats.worstDay ? (
                      <>
                        <div className={`dg-card-value ${pnlClass(stats.worstDay.pnl)}`}>{fmtPnl(stats.worstDay.pnl)}</div>
                        <div className="dg-card-sub">{stats.worstDay.label}</div>
                      </>
                    ) : (
                      <>
                        <div className="dg-card-value">No Days</div>
                        <div className="dg-card-sub">No trading days yet</div>
                      </>
                    )}
                  </div>
                </div>

                <section className="dg-equity" aria-label="Cumulative equity">
                  <div className="dg-equity-head">
                    <h3>Cumulative Equity (USD)</h3>
                    <div className="dg-range" role="group" aria-label="Equity range">
                      {([30, 90, "all"] as EquityRange[]).map((r) => (
                        <button key={String(r)} className={range === r ? "active" : ""}
                          aria-pressed={range === r} onClick={() => setRange(r)}>
                          {r === "all" ? "All" : `${r} Days`}
                        </button>
                      ))}
                    </div>
                  </div>
                  {equity.length > 0 ? (
                    <>
                      <EquityChart points={equity} />
                      <div className="dg-equity-meta">
                        <span>Window P&amp;L <b className={pnlClass(equity[equity.length - 1].cumPnl)}>{fmtPnl(equity[equity.length - 1].cumPnl)}</b></span>
                        <span>Trading days <b>{equity.length}</b></span>
                        <span>Realized P&amp;L only — not account balance</span>
                      </div>
                    </>
                  ) : (
                    <div className="dg-equity-empty">
                      {stats.tradeCount > 0
                        ? `No closed trades in the last ${range === "all" ? "" : `${range} `}days. Try a wider range.`
                        : "No closed trades yet — your equity curve appears here after your first journaled trade."}
                    </div>
                  )}
                </section>
              </>
            )}

            <p className="dg-footnote">
              Stats cover closed simulator, Daily Replay (finalized) and real-market trades from
              your <Link href="/journal">Trade Journal</Link> — the same set the journal overview
              aggregates. Win % excludes breakevens. Simulated trading only; not financial advice.
            </p>
          </main>
        </div>
      </div>

      <Link className="dg-fab"
        href={user ? "/journal?tab=trades&add=1" : "/login"}
        aria-label={user ? "Add a trade" : "Sign in to add a trade"}
        title={user ? "Add a trade" : "Sign in to add a trade"}>
        <Icon name="plus" size={27} />
      </Link>
    </div>
  );
}
