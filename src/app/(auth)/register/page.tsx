import type { Metadata } from "next";
import { Closed, RegisterForm } from "@/components/auth-forms";
import { env } from "@/server/env";
export const metadata: Metadata = { title: "Create your account" };
export default function Page() { return env().REGISTRATION_OPEN ? <RegisterForm /> : <Closed />; }
