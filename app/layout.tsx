import "./globals.css";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Basil & Brass RSVP Assistant",
  description:
    "Upload an event roster. The assistant runs the whole RSVP lifecycle and hands the host a Final headcount.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
