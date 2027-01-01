import type { MetadataRoute } from "next";
import { BRAND } from "@/lib/brand";
export default function manifest(): MetadataRoute.Manifest {
  return { name: BRAND, short_name: BRAND, description: "Website monitoring that stays awake", id: "/dashboard", start_url: "/dashboard", scope: "/", display: "standalone", background_color: "#050506", theme_color: "#050506",
    icons: [192, 512].flatMap((s) => (["any", "maskable"] as const).map((purpose) => ({ src: `/app-icon-${s}.png`, sizes: `${s}x${s}`, type: "image/png", purpose }))) };
}
