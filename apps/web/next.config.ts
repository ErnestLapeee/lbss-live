import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Pre-built workspace package (packages/shared/dist); keeps server/client bundles in sync
  transpilePackages: ['@lbss/shared'],
  poweredByHeader: false,
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        { key: 'Content-Security-Policy', value: "base-uri 'self'; object-src 'none'" },
      ],
    }];
  },
  async redirects() {
    return [
      { source: '/players', destination: '/stats', permanent: true },
      { source: '/news/:path*', destination: '/media/:path*', permanent: true },
    ];
  },
};

export default nextConfig;
