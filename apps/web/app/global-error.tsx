"use client";

/**
 * The boundary of last resort.
 *
 * `app/error.tsx` handles a route that threw, but it renders INSIDE the root layout —
 * so it cannot help when the root layout itself is what failed. This replaces the
 * whole document, which is why it has to render its own <html> and <body>.
 *
 * It also means none of the app's CSS is guaranteed to be present, so the styling here
 * is inline. A crash page that depends on the stylesheet that may have been what broke
 * is not a crash page.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "24px",
          fontFamily:
            "system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
          background: "#E8EBEE",
          color: "#16191C",
        }}
      >
        <div
          style={{
            maxWidth: "420px",
            width: "100%",
            border: "1px solid #B7C0C7",
            background: "#F4F6F8",
          }}
        >
          <div style={{ height: "4px", background: "#8F3F3B" }} />
          <div style={{ padding: "20px" }}>
            <h1
              style={{
                margin: 0,
                fontSize: "18px",
                textTransform: "uppercase",
                letterSpacing: "0.04em",
              }}
            >
              The application could not start
            </h1>
            <p style={{ margin: "8px 0 0", fontSize: "14px", color: "#40484D" }}>
              Reload the page. If this keeps happening, your employer can report the
              reference below.
            </p>

            <div style={{ marginTop: "20px", display: "flex", gap: "8px" }}>
              <button
                type="button"
                onClick={reset}
                style={{
                  minHeight: "44px",
                  padding: "0 16px",
                  border: "1px solid #2F5C8A",
                  background: "#3D6FA5",
                  color: "#fff",
                  fontSize: "14px",
                  cursor: "pointer",
                }}
              >
                Reload
              </button>
              {error.digest && (
                <span
                  style={{
                    marginLeft: "auto",
                    alignSelf: "center",
                    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                    fontSize: "12px",
                    color: "#626B70",
                  }}
                >
                  {error.digest}
                </span>
              )}
            </div>
          </div>
        </div>
      </body>
    </html>
  );
}
