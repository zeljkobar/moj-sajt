import type { NextConfig } from 'next';

const config: NextConfig = {
  devIndicators: false,
  poweredByHeader: false,
  turbopack: { root: process.cwd() },
  async rewrites() {
    return [
      {
        source: '/api/:path*',
        destination: 'http://127.0.0.1:3101/api/:path*',
      },
    ];
  },
  async redirects() {
    return [
      { source: '/', destination: '/prijava', permanent: false },
      { source: '/prijava.html', destination: '/prijava', permanent: false },
      {
        source: '/dashboard.html',
        destination: '/dashboard',
        permanent: false,
      },
    ];
  },
};
export default config;
