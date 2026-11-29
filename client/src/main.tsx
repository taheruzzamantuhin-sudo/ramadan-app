import { spaceQueryClient } from "@hatch/space-sdk/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { Component, StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./theme.css";

const rootEl = document.querySelector<HTMLElement>("[data-generated-space-root]");
if (!rootEl) {
  throw new Error("missing generated space root element");
}

// ---------- startup safety net ----------
// যেকোনো অপ্রত্যাশিত রেন্ডার ত্রুটি যেন অ্যাপকে মৃত পর্দায় আটকে না
// রাখে: ত্রুটি ধরে একটি সরল পুনরুদ্ধার পর্দা দেখায় — আবার চেষ্টা,
// অথবা শেষ উপায় হিসেবে ডিভাইসে সংরক্ষিত তথ্য মুছে নতুন করে খোলা
// (সার্ভারের অ্যাকাউন্ট ও তথ্য অক্ষত থাকে; শুধু ফোনে আবার লগইন
// করতে হবে)। পর্দাটি inline style-এ, যাতে থিম CSS লোড না হলেও
// ঠিকঠাক দেখায়।
class BootErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown) {
    // কনসোলে রেখে দেওয়া হলো — ডিবাগের সময় কাজে লাগবে।
    console.error("আমলখাতা startup/render error:", error);
  }

  private resetAndReload = () => {
    try {
      localStorage.clear();
    } catch {
      // storage unavailable — reload anyway
    }
    window.location.reload();
  };

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "24px",
          background: "#0b3d2e",
          color: "#ffffff",
          fontFamily: "system-ui, sans-serif",
          textAlign: "center",
        }}
      >
        <div style={{ maxWidth: "340px" }}>
          <p style={{ fontSize: "20px", fontWeight: 700, margin: "0 0 8px" }}>
            অ্যাপটি খুলতে সমস্যা হয়েছে
          </p>
          <p style={{ fontSize: "14px", lineHeight: 1.7, opacity: 0.85, margin: "0 0 20px" }}>
            দুঃখিত — আবার চেষ্টা করে দেখুন। তাতেও না খুললে সংরক্ষিত তথ্য
            মুছে নতুন করে খুলুন; আপনার অ্যাকাউন্ট ও সার্ভারের তথ্য ঠিকই
            থাকবে, শুধু আবার লগইন করতে হবে।
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              display: "block",
              width: "100%",
              padding: "12px",
              marginBottom: "10px",
              borderRadius: "12px",
              border: "none",
              background: "#c9a227",
              color: "#231a00",
              fontSize: "16px",
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            আবার চেষ্টা করুন
          </button>
          <button
            type="button"
            onClick={this.resetAndReload}
            style={{
              display: "block",
              width: "100%",
              padding: "12px",
              borderRadius: "12px",
              border: "1px solid rgba(255,255,255,0.5)",
              background: "transparent",
              color: "#ffffff",
              fontSize: "15px",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            সংরক্ষিত তথ্য মুছে আবার খুলুন
          </button>
        </div>
      </div>
    );
  }
}

// If you edit this file: keep `<QueryClientProvider client={spaceQueryClient}>`
// wrapping the app (every space shares the SDK's QueryClient), and keep
// BOTH the `hatch-space-root` class AND the `data-hatch-space-root`
// attribute on the outer div. The SDK styles select on
// `.hatch-space-root[data-hatch-space-root]` to apply mobile safe-area
// insets (notches, gesture bars, etc.), correct viewport sizing, and
// hosting header/chrome offsets — dropping either breaks layout silently.
createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={spaceQueryClient}>
      <div className="hatch-space-root" data-hatch-space-root>
        <BootErrorBoundary>
          <App />
        </BootErrorBoundary>
      </div>
    </QueryClientProvider>
  </StrictMode>,
);
