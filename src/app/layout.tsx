import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { Toaster } from "sonner";
import { DevAgentation } from "@/components/DevAgentation";
import "./globals.css";

const inter = Inter({ variable: "--font-inter", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Registry Search",
  description: "One business name, searched across U.S. state business registries by an agent on Kernel cloud browsers.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${inter.variable} h-full`}>
      <body className="min-h-full">
        {children}
        <Toaster
          position="bottom-center"
          toastOptions={{
            style: {
              fontFamily: "var(--font-inter), sans-serif",
              fontSize: "13px",
              borderRadius: "10px",
              border: "none",
              boxShadow: "var(--shadow-pop)",
              color: "var(--fg)",
            },
          }}
        />
        <DevAgentation />
      </body>
    </html>
  );
}
