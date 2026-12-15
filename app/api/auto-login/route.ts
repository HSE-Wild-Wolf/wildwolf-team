import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
// Retain old bookmarks without silently assigning the first person's identity.
export async function GET(request:NextRequest){
  return NextResponse.redirect(new URL(await getCurrentUser()?"/":"/login",request.url));
}
