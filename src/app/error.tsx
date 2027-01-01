"use client";
import { Button } from "@/components/ui";
export default function ErrorPage({ reset }: { error: Error; reset: () => void }) { return <div className="grid min-h-[60dvh] place-items-center px-5"><div><h1 className="display text-3xl">This page failed to load</h1><p className="mt-3 mb-6 text-dim">Your monitors aren&rsquo;t affected. They run separately from this page.</p><Button look="primary" onClick={reset}>Try again</Button></div></div>; }
