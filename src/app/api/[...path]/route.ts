import { api } from "@/server/api";

export const dynamic = "force-dynamic";
const handler = (req: Request) => api.fetch(req);
export { handler as GET, handler as POST, handler as PUT, handler as PATCH, handler as DELETE };
