import { isIPv4 } from 'node:net'
import type { NextConfig } from "next";

const lanHost = process.env.DEV_LAN_HOST?.trim() ?? ''

const nextConfig: NextConfig = {
  ...(isIPv4(lanHost) ? { allowedDevOrigins: [lanHost], devIndicators: false } : {}),
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
  experimental: {
    agentUpgrade: "security",
  },
};

export default nextConfig;
