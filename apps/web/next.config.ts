import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Pre-built workspace package (packages/shared/dist); keeps server/client bundles in sync
  transpilePackages: ['@lbss/shared'],
  async redirects() {
    return [
      { source: '/players', destination: '/stats', permanent: true },
      { source: '/news/:path*', destination: '/media/:path*', permanent: true },
    ];
  },
};

export default nextConfig;
