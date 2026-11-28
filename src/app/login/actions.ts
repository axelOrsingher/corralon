"use server";

import { redirect } from "next/navigation";
import { z } from "zod";

import { homePathForRole } from "@/domain/access";
import { t } from "@/i18n/es";
import { authenticate } from "@/server/auth/login";
import { startSession } from "@/server/auth/session";
import { getDb } from "@/server/db/client";

export type LoginState = {
  error: string | null;
  /** Echoed back so the form keeps what the user typed. */
  email: string;
};

const loginSchema = z.object({
  email: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(200),
});

export async function login(_previous: LoginState, formData: FormData): Promise<LoginState> {
  const rawEmail = formData.get("email");
  const email = typeof rawEmail === "string" ? rawEmail.trim().slice(0, 254) : "";

  const parsed = loginSchema.safeParse({ email: rawEmail, password: formData.get("password") });
  if (!parsed.success) {
    return { error: t("auth.login.invalidInput"), email };
  }

  const user = await authenticate(getDb(), parsed.data.email, parsed.data.password);
  if (!user) {
    return { error: t("auth.login.invalidCredentials"), email };
  }

  await startSession(user);
  redirect(homePathForRole(user.role));
}
