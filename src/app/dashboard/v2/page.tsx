import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getCurrentIdentity } from "@/server/auth/access";
import Operations from "./ui";
import "./v2.css";
export default async function Page() {
  const identity = await getCurrentIdentity(new Headers(await headers()));
  if (!identity) redirect("/login?next=%2Fdashboard%2Fv2");
  return <Operations identity={identity} />;
}
