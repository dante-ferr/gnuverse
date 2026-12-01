import { isIPv4 } from 'node:net'
import { withPayload } from '@payloadcms/next/withPayload'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const lanHost = process.env.DEV_LAN_HOST?.trim() ?? ''

export default withPayload({
  ...(isIPv4(lanHost) ? { allowedDevOrigins: [lanHost] } : {}),
  outputFileTracingRoot: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  serverExternalPackages: ['@payloadcms/email-nodemailer', 'nodemailer'],
  experimental: {
    agentUpgrade: 'security',
  },
})
