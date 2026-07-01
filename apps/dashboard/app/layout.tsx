export const metadata = { title: "box-gateway" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "ui-sans-serif, system-ui", margin: 0, background: "#0b0b0c", color: "#e8e8ea" }}>
        <main style={{ maxWidth: 980, margin: "0 auto", padding: 24 }}>{children}</main>
      </body>
    </html>
  );
}
