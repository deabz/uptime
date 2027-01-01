"use client";
import { MotionConfig } from "motion/react";
import { Toaster } from "sonner";

/** `reducedMotion="user"` turns off movement everywhere for people who've asked their system for less. */
export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <MotionConfig reducedMotion="user" transition={{ type: "spring", stiffness: 420, damping: 36 }}>
      {children}
      <Toaster theme="dark" position="bottom-right" toastOptions={{ style: { background: "#1f1f26", border: "1px solid rgb(255 255 255 / .12)", color: "#f4f3f9", fontFamily: "inherit" } }} />
    </MotionConfig>
  );
}
