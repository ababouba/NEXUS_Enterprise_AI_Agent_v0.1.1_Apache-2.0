// SPDX-License-Identifier: Apache-2.0
import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "NEXUS — وكيل مؤسسي ذكي للإنتاج",
  description:
    "منصة تجريبية لوكيل ذكاء اصطناعي: تنسيق مهام قائم على الرسم البياني، ذاكرة PostgreSQL، نقاط تفتيش، ضوابط أمنية استدلالية، وسجل تدقيق مترابط ببصمات قابل للتحقق.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ar" dir="rtl">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
