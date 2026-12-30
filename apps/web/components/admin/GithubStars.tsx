"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useTranslation } from "@/lib/i18n/client";
import type { StarProblem, StarStatus } from "@/server/atlasStars";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, LoaderCircle, TriangleAlert } from "lucide-react";

// Opens with only the right to star chosen.
const NEW_TOKEN = `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams(
  {
    name: "DenAtlas stars",
    description: "Stars the repositories you save in DenAtlas",
    expires_in: "none",
    starring: "write",
  },
)}`;
const KEY = ["atlas-github-stars"];

type Answer = StarStatus & { refused: StarProblem | "account" | null };

async function request(body: { on?: boolean; token?: string } = {}) {
  const response = await fetch("/api/atlas/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "stars", ...body }),
  });
  if (!response.ok) throw new Error("Stars failed");
  return (await response.json()) as Answer;
}

/** Stars saved repositories on GitHub. Part of the GitHub settings. */
export default function GithubStars() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [asking, setAsking] = useState(false);
  const { data } = useQuery({
    queryKey: KEY,
    queryFn: () => request(),
    refetchInterval: ({ state }) => (state.data?.running ? 3000 : false),
  });
  const turn = useMutation({
    mutationFn: request,
    onSuccess: (answer) => {
      client.setQueryData(KEY, answer);
      setAsking(!answer.on && !!answer.refused);
    },
  });
  if (!data) return null;
  const refused = turn.data?.refused;
  // Without any token yet there is nothing wrong, only something to fill in.
  const problem =
    refused === "token" && !turn.variables?.token
      ? null
      : (refused ?? data.problem);
  const needsToken =
    asking || (data.on && (problem === "token" || problem === "permission"));

  return (
    <section className="mx-4 space-y-3 border-t py-5 text-sm">
      <h3 className="text-base font-semibold">{t("atlas.stars.heading")}</h3>
      <p className="text-muted-foreground">{t("atlas.stars.hint")}</p>
      <label className="flex items-center gap-3 rounded-lg border p-3 font-medium">
        <Switch
          checked={data.on || asking}
          disabled={turn.isPending}
          onCheckedChange={(on) => {
            // A token that is saved already may do.
            if (on || data.on) turn.mutate({ on });
            else setAsking(false);
          }}
        />
        {t(data.on ? "atlas.stars.on" : "atlas.stars.turn_on")}
      </label>
      {needsToken && (
        <form
          className="space-y-3 rounded-lg border p-3"
          onSubmit={(e) => {
            e.preventDefault();
            const token = new FormData(e.currentTarget).get("token");
            turn.mutate({ on: true, token: String(token) });
          }}
        >
          <p>{t("atlas.stars.token_hint")}</p>
          <Button asChild type="button" variant="outline">
            <a href={NEW_TOKEN} target="_blank" rel="noreferrer">
              {t("atlas.stars.create")}
              <ArrowUpRight className="size-4" />
            </a>
          </Button>
          <label className="grid gap-2">
            {t("atlas.stars.token")}
            <Input
              name="token"
              type="password"
              autoComplete="off"
              placeholder="github_pat_…"
              required
            />
          </label>
          <Button type="submit" disabled={turn.isPending}>
            {turn.isPending && <LoaderCircle className="size-4 animate-spin" />}
            {t("atlas.stars.turn_on")}
          </Button>
        </form>
      )}
      {problem && (
        <p
          role="alert"
          className="flex gap-2 text-amber-800 dark:text-amber-300"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
          {t(`atlas.stars.problem_${problem}`)}
        </p>
      )}
      {turn.isError && <p role="alert">{t("atlas.auto.failed")}</p>}
      {data.on && (
        <p role="status" className="flex items-center gap-2">
          {data.running && <LoaderCircle className="size-4 animate-spin" />}
          {t("atlas.stars.given", { count: data.given })}{" "}
          {data.left > 0 && t("atlas.stars.left", { count: data.left })}
        </p>
      )}
    </section>
  );
}
