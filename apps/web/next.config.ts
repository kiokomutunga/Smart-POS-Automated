import type { NextConfig } from "next";

const config: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@kyapta/money"],
  poweredByHeader: false,
};

export default config;
