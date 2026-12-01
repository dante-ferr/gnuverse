import { isIPv4 } from 'node:net'
import type { NextConfig } from "next";

const lanHost = process.env.DEV_LAN_HOST?.trim() ?? ''

const nextConfig: NextConfig = {
  // Next only trusts `localhost` in dev; without this, pages opened on 127.0.0.1
  // never hydrate (buttons do nothing, lobbies stay "Carregando…").
  allowedDevOrigins: ['127.0.0.1', ...(isIPv4(lanHost) ? [lanHost] : [])],
  ...(isIPv4(lanHost) ? { devIndicators: false } : {}),
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
  experimental: {
    agentUpgrade: "security",
  },
};

export default nextConfig;
