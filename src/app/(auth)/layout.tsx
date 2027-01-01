import { Logo } from "@/components/ui";
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return <div className="relative grid min-h-dvh place-items-center px-5 py-16"><div className="sky" aria-hidden /><div className="relative w-full max-w-sm"><div className="mb-8"><Logo /></div>{children}</div></div>;
}
