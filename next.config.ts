import type { NextConfig } from "next";

const fastApiUrl = process.env.FASTAPI_URL ?? "http://localhost:8000";

const nextConfig: NextConfig = {
  async rewrites() {
    return [
      {
        source: "/api/v1/:path*",
        destination: `${fastApiUrl}/api/v1/:path*`,
      },
    ];
  },
};

export default nextConfig;
