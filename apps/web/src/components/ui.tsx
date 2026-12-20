import type { ReactNode } from "react";
import { AlertCircle, CheckCircle2, Clock, Info } from "lucide-react";

export function StatusBadge({ status }: Readonly<{ status: string }>) {
  const normalized = status.toUpperCase();
  let bg = "var(--ph-surface-muted)";
  let fg = "var(--ph-text-muted)";
  let Icon = Info;

  if (
    [
      "SUCCESS",
      "PAID",
      "PUBLISHED",
      "VALID",
      "DELIVERED",
      "COMPLETED",
      "CONFIRMED",
      "ACKNOWLEDGED",
      "ACTIVE",
    ].includes(normalized)
  ) {
    bg = "var(--ph-success-bg)";
    fg = "var(--ph-success-fg)";
    Icon = CheckCircle2;
  } else if (
    [
      "PENDING",
      "QUEUED",
      "RUNNING",
      "SCHEDULED",
      "MANUAL_REVIEW",
      "REQUIRES_RECONCILIATION",
      "FALLBACK_REQUIRED",
      "PREPARED",
    ].includes(normalized)
  ) {
    bg = "var(--ph-warn-bg)";
    fg = "var(--ph-warn-fg)";
    Icon = Clock;
  } else if (
    [
      "FAILED",
      "CORRUPT",
      "CANCELLED",
      "WITHDRAWN",
      "SUPERSEDED",
      "ABSENT_FLAGGED",
    ].includes(normalized)
  ) {
    bg = "var(--ph-error-bg)";
    fg = "var(--ph-error-fg)";
    Icon = AlertCircle;
  }

  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "5px",
        padding: "2px 8px",
        borderRadius: "4px",
        background: bg,
        color: fg,
        fontSize: "12px",
        fontWeight: 600,
        letterSpacing: "0.01em",
      }}
    >
      <Icon size={12} aria-hidden="true" />
      {normalized}
    </span>
  );
}

export function Panel({
  title,
  description,
  actions,
  children,
}: Readonly<{
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
}>) {
  return (
    <section
      style={{
        background: "var(--ph-surface)",
        border: "1px solid var(--ph-border)",
        borderRadius: "var(--ph-radius)",
        marginBottom: "16px",
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          padding: "14px 18px",
          borderBottom: "1px solid var(--ph-border)",
          gap: "12px",
          flexWrap: "wrap",
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: "15px", fontWeight: 600 }}>
            {title}
          </h2>
          {description ? (
            <p
              style={{
                margin: "2px 0 0",
                fontSize: "12.5px",
                color: "var(--ph-text-muted)",
              }}
            >
              {description}
            </p>
          ) : null}
        </div>
        {actions ? (
          <div style={{ display: "flex", gap: "8px" }}>{actions}</div>
        ) : null}
      </div>
      <div style={{ padding: "16px 18px" }}>{children}</div>
    </section>
  );
}

export function MetricStrip({
  items,
}: Readonly<{ items: Array<{ label: string; value: string | number }> }>) {
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
        gap: "12px",
        marginBottom: "16px",
      }}
    >
      {items.map((item) => (
        <div
          key={item.label}
          style={{
            background: "var(--ph-surface)",
            border: "1px solid var(--ph-border)",
            borderRadius: "var(--ph-radius)",
            padding: "12px 16px",
          }}
        >
          <div
            style={{
              fontSize: "12px",
              color: "var(--ph-text-muted)",
              fontWeight: 500,
            }}
          >
            {item.label}
          </div>
          <div
            className="ph-tabular"
            style={{ fontSize: "20px", fontWeight: 700, marginTop: "4px" }}
          >
            {item.value}
          </div>
        </div>
      ))}
    </div>
  );
}

export function PrimaryButton({
  children,
  onClick,
  disabled,
  type = "button",
}: Readonly<{
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  type?: "button" | "submit";
}>) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      style={{
        background: disabled ? "#94a3b8" : "var(--ph-primary)",
        color: "#ffffff",
        border: "none",
        borderRadius: "var(--ph-radius)",
        padding: "8px 14px",
        fontWeight: 600,
        fontSize: "13px",
        cursor: disabled ? "not-allowed" : "pointer",
      }}
    >
      {children}
    </button>
  );
}

export function SecondaryButton({
  children,
  onClick,
  disabled,
}: Readonly<{
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
}>) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      style={{
        background: "var(--ph-surface)",
        color: "var(--ph-text)",
        border: "1px solid var(--ph-border)",
        borderRadius: "var(--ph-radius)",
        padding: "7px 13px",
        fontWeight: 500,
        fontSize: "13px",
        cursor: disabled ? "not-allowed" : "pointer",
      }}
    >
      {children}
    </button>
  );
}
