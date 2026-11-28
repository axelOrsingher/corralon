"use server";

import { redirect } from "next/navigation";

import { LOGIN_PATH } from "@/domain/access";
import { endSession } from "@/server/auth/session";

export async function logout(): Promise<void> {
  await endSession();
  redirect(LOGIN_PATH);
}
