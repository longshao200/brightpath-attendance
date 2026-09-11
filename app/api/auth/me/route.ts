import { getUser } from "@/lib/server-auth";

export async function GET(request: Request) {
  const user = await getUser(request);
  return user ? Response.json({ user }) : Response.json({ user: null }, { status: 401 });
}
