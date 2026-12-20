import { useState, type ReactNode } from "react";
import { LogOut, Menu, ShieldCheck, X } from "lucide-react";
import type { UserSession } from "../api/client";

export interface NavItem {
  id: string;
  label: string;
  icon: ReactNode;
}

export function AppShell({
  session,
  navItems,
  activeTab,
  onSelectTab,
  onLogout,
  children,
}: Readonly<{
  session: UserSession;
  navItems: NavItem[];
  activeTab: string;
  onSelectTab: (id: string) => void;
  onLogout: () => void;
  children: ReactNode;
}>) {
  const [desktopCollapsed, setDesktopCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  function handleHamburgerClick() {
    if (window.innerWidth <= 768) {
      setMobileOpen((v) => !v);
    } else {
      setDesktopCollapsed((v) => !v);
    }
  }

  const sidebarClasses = [
    "ph-sidebar",
    desktopCollapsed ? "ph-sidebar--collapsed" : "",
    mobileOpen ? "ph-sidebar--mobile-open" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="ph-shell">
      <div
        className={`ph-sidebar-backdrop ${mobileOpen ? "ph-sidebar-backdrop--visible" : ""}`}
        onClick={() => setMobileOpen(false)}
        aria-hidden="true"
      />

      <aside aria-label="Primary Navigation" className={sidebarClasses}>
        <div
          style={{
            height: "56px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "0 16px",
            borderBottom: "1px solid rgba(255,255,255,0.12)",
            fontWeight: 700,
            fontSize: "15px",
            letterSpacing: "0.01em",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "10px",
              minWidth: 0,
            }}
          >
            <ShieldCheck
              size={18}
              aria-hidden="true"
              style={{ flexShrink: 0 }}
            />
            <span className="ph-sidebar-label">ParikshaHub</span>
          </div>
          <button
            type="button"
            className="ph-sidebar-close"
            aria-label="Close navigation"
            onClick={() => setMobileOpen(false)}
          >
            <X size={18} />
          </button>
        </div>

        <nav style={{ padding: "12px 10px", flex: 1 }}>
          {navItems.map((item) => {
            const active = item.id === activeTab;
            return (
              <button
                key={item.id}
                type="button"
                title={item.label}
                className="ph-nav-btn"
                onClick={() => {
                  onSelectTab(item.id);
                  setMobileOpen(false);
                }}
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  gap: "10px",
                  padding: "9px 12px",
                  marginBottom: "4px",
                  border: "none",
                  borderRadius: "var(--ph-radius)",
                  background: active ? "rgba(255,255,255,0.15)" : "transparent",
                  color: active ? "#ffffff" : "rgba(255,255,255,0.78)",
                  fontWeight: active ? 600 : 500,
                  textAlign: "left",
                  cursor: "pointer",
                }}
              >
                <span style={{ display: "inline-flex", flexShrink: 0 }}>
                  {item.icon}
                </span>
                <span className="ph-sidebar-label">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div
          className="ph-sidebar-user"
          style={{
            padding: "12px 14px",
            borderTop: "1px solid rgba(255,255,255,0.12)",
            fontSize: "12px",
          }}
        >
          <div style={{ fontWeight: 600 }}>{session.user.fullName}</div>
          <div style={{ color: "rgba(255,255,255,0.7)", marginTop: "2px" }}>
            {session.user.role}
          </div>
        </div>
      </aside>

      <div
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          minWidth: 0,
        }}
      >
        <header
          style={{
            height: "56px",
            background: "var(--ph-surface)",
            borderBottom: "1px solid var(--ph-border)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "0 20px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <button
              type="button"
              aria-label="Toggle navigation"
              aria-expanded={mobileOpen || !desktopCollapsed}
              onClick={handleHamburgerClick}
              style={{
                background: "none",
                border: "1px solid var(--ph-border)",
                borderRadius: "var(--ph-radius)",
                padding: "5px 8px",
                cursor: "pointer",
                display: "inline-flex",
              }}
            >
              <Menu size={16} />
            </button>
            <span style={{ color: "var(--ph-text-muted)", fontSize: "13px" }}>
              State Recruitment Board /{" "}
              <strong style={{ color: "var(--ph-text)" }}>
                {session.user.role}
              </strong>
            </span>
          </div>

          <button
            type="button"
            onClick={onLogout}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              background: "none",
              border: "1px solid var(--ph-border)",
              borderRadius: "var(--ph-radius)",
              padding: "6px 10px",
              cursor: "pointer",
              fontSize: "13px",
            }}
          >
            <LogOut size={14} />
            Sign out
          </button>
        </header>

        <main
          style={{ padding: "20px 24px", maxWidth: "1280px", width: "100%" }}
        >
          {children}
        </main>
      </div>
    </div>
  );
}
