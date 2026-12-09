import type { NextConfig } from "next";

// Operator-mounted receipts are never part of the public application bundle.
const config: NextConfig = {
  outputFileTracingExcludes: {
    "/*": ["./data/**/*", "./.local/**/*", "./.env*", "./private/**/*", "./archive/**/*", "./briefing/**/*"],
  },
};
export default config;
