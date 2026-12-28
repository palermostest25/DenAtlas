import { redirect } from "next/navigation";
import ConnectApp from "@/components/connect/ConnectApp";
import KarakeepLogo from "@/components/KarakeepIcon";
import { getServerAuthSession } from "@/server/auth";
import { eq } from "drizzle-orm";

import { db } from "@karakeep/db";
import { oauthClients } from "@karakeep/db/schema";

export default async function ConnectPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getServerAuthSession();
  // Only the owner can connect apps
  if (session?.user.role !== "admin") {
    redirect("/");
  }
  const params = await searchParams;
  const [client] =
    typeof params.client_id === "string"
      ? await db
          .select({ name: oauthClients.name })
          .from(oauthClients)
          .where(eq(oauthClients.clientId, params.client_id))
      : [];
  if (!client || typeof params.redirect_uri !== "string") {
    redirect("/");
  }

  return (
    <div className="flex min-h-screen justify-center bg-gradient-to-b from-teal-500/[0.06] via-background to-background px-4 py-12 sm:px-6 sm:pt-[12vh] lg:px-8">
      <div className="w-full max-w-md space-y-8">
        <div className="flex items-center justify-center">
          <KarakeepLogo height={72} />
        </div>
        <ConnectApp
          app={client.name ?? "ChatGPT"}
          email={session.user.email}
          host={new URL(params.redirect_uri).host}
          canWrite={
            typeof params.scope === "string" &&
            params.scope.split(" ").includes("atlas:readwrite")
          }
        />
      </div>
    </div>
  );
}
