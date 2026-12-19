import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async redirects() {
    const mobileOrigin = "https://kiara-operations-mobile.vercel.app";
    const mobileRoutes = [
      "inbox",
      "orders",
      "reports",
      "account",
      "field",
      "campaigns",
      "districts",
      "team",
      "conversation",
      "customer",
      "session",
    ];

    return [
      { source: "/", destination: `${mobileOrigin}/`, permanent: false },
      { source: "/login", destination: `${mobileOrigin}/login`, permanent: false },
      ...mobileRoutes.map((route) => ({
        source: `/${route}/:path*`,
        destination: `${mobileOrigin}/${route}/:path*`,
        permanent: false,
      })),
    ];
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(self), microphone=(self), geolocation=(self)",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
