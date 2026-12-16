"use client";
import { useState } from "react";
import {
  Check,
  ChevronDown,
  RefreshCw,
  Sparkles,
  ShieldCheck,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useTranslation } from "@/lib/i18n/client";
import type { Options, Slot } from "@/server/atlasModels";

const presets: Record<string, string> = {
  CLIProxyAPI: "",
  OpenRouter: "https://openrouter.ai/api/v1",
  OpenAI: "https://api.openai.com/v1",
  Gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  DeepSeek: "https://api.deepseek.com/v1",
  Groq: "https://api.groq.com/openai/v1",
  Mistral: "https://api.mistral.ai/v1",
  xAI: "https://api.x.ai/v1",
  Together: "https://api.together.xyz/v1",
  Fireworks: "https://api.fireworks.ai/inference/v1",
  Cerebras: "https://api.cerebras.ai/v1",
  Perplexity: "https://api.perplexity.ai",
  NVIDIA: "https://integrate.api.nvidia.com/v1",
  "Hugging Face": "https://router.huggingface.co/v1",
  "GitHub Models": "https://models.github.ai/inference",
  Ollama: "",
  "LM Studio": "",
  LiteLLM: "",
  vLLM: "",
  Custom: "",
};
interface Saved {
  origin: string;
  detail: string;
  options?: Options;
  anonymous?: boolean;
  lan?: boolean;
}
const field = "w-full rounded-lg border bg-background px-3 py-2 text-sm";
const label = "grid gap-1.5 text-sm font-medium";
const names = {
  assistant: "atlas.primary",
  backup: "atlas.backup",
  reserve: "atlas.reserve",
} as const;
function preset(origin?: string) {
  return origin
    ? (Object.keys(presets).find((k) => presets[k] === origin) ??
        (origin.includes(":8317/") ? "CLIProxyAPI" : "Custom"))
    : "CLIProxyAPI";
}

function Profile({ name, saved }: { name: Slot; saved?: Saved }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const primary = name === "assistant";
  const [kind, setKind] = useState(
    saved ? preset(saved.origin) : primary ? "CLIProxyAPI" : "OpenRouter",
  );
  const [origin, setOrigin] = useState(saved?.origin ?? presets[kind]);
  const [key, setKey] = useState("");
  const [anonymous, setAnonymous] = useState(saved?.anonymous ?? false);
  const [lan, setLan] = useState(saved?.lan ?? false);
  const [model, setModel] = useState(
    saved?.detail ?? (primary ? "auto" : "openrouter/free"),
  );
  const [ids, setIds] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState("");
  const opts = saved?.options;
  const [preferences, setPreferences] = useState<Options>({
    home: primary,
    ingest: primary,
    splitNotes: true,
    compactContext: true,
    schemaPlanning: true,
    autoTags: true,
    expand: true,
    style: "brief",
    scope: "personal",
    timeout: 18,
    tokens: 700,
    citations: 5,
    preference: "quality",
    additional: "",
    fallback: true,
    instructions: "",
    organizeInstructions: "",
    syncHours: 6,
    probeWebUi: true,
    ...opts,
  });
  function change(patch: Partial<Options>) {
    setPreferences((p) => ({ ...p, ...patch }));
    setMessage("");
  }
  function reset(value: string) {
    setOrigin(value);
    setKey("");
    setIds([]);
    setMessage("");
    setLan(false);
    setFilter("");
    setAnonymous(false);
  }
  async function run(action: "models" | "test" | "save" | "remove") {
    if (busy) return;
    setBusy(action);
    setMessage("");
    setFailed(false);
    try {
      const value = {
        origin,
        detail: model.trim() || "auto",
        key,
        anonymous,
        lan,
        options: preferences,
      };
      const res = await fetch("/api/atlas/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          name,
          value: action === "remove" ? undefined : value,
        }),
      });
      if (!res.ok) throw Error();
      const result = await res.json();
      if (action === "models") {
        setIds(result.ids);
        setFilter("");
        setMessage(
          t("atlas.discovered", { total: result.ids.length }) +
            (result.preferred ? " · " + result.preferred : ""),
        );
      } else if (action === "test") {
        setMessage(
          t("atlas.tested", { model: result.model, ms: result.elapsed }),
        );
      } else {
        setKey("");
        setMessage(
          t(action === "remove" ? "atlas.removed_config" : "atlas.saved_model"),
        );
        client.setQueryData(["atlas-setup"], result);
        void client.invalidateQueries({ queryKey: ["atlas-conversation"] });
        void client.invalidateQueries({ queryKey: ["atlas-ai"] });
      }
    } catch {
      setFailed(true);
      setMessage(t("atlas.ai_error"));
    } finally {
      setBusy("");
    }
  }
  const filtered = ids.filter((id) =>
    id.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const canKeep = !!saved && !saved.anonymous && saved.origin === origin;
  const ready = !!origin && (anonymous || canKeep || !!key);
  return (
    <div className="space-y-4 p-4 pt-1 text-sm">
      <fieldset disabled={!!busy} className="grid min-w-0 gap-4">
        <label className={label}>
          {t("atlas.preset")}
          <select
            value={kind}
            className={field}
            onChange={(e) => {
              const next = e.target.value;
              setKind(next);
              reset(presets[next]);
              setModel(next === "OpenRouter" ? "openrouter/free" : "auto");
              change({ additional: "" });
            }}
          >
            {Object.keys(presets).map((p) => (
              <option key={p} value={p}>
                {p === "Custom" ? t("atlas.custom") : p}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          {t("atlas.address")}
          <Input
            type="url"
            autoComplete="off"
            readOnly={!!presets[kind]}
            placeholder={
              kind === "CLIProxyAPI"
                ? "http://192.168.1.10:8317/v1"
                : "https://server.example/v1"
            }
            value={origin}
            onChange={(e) => reset(e.target.value)}
          />
        </label>
        {origin.startsWith("http:") && (
          <label className="flex items-start gap-2 text-amber-800 dark:text-amber-300">
            <input
              type="checkbox"
              checked={lan}
              onChange={(e) => setLan(e.target.checked)}
            />
            {t("atlas.lan")}
          </label>
        )}
        {!anonymous && (
          <label className={label}>
            {t("atlas.access_key")}
            <Input
              type="password"
              autoComplete="new-password"
              value={key}
              placeholder={canKeep ? t("atlas.saved_key") : ""}
              onChange={(e) => {
                setKey(e.target.value);
                setIds([]);
                setMessage("");
              }}
            />
          </label>
        )}
        {!presets[kind] && (
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={anonymous}
              onChange={(e) => {
                setAnonymous(e.target.checked);
                setKey("");
              }}
            />
            {t("atlas.anonymous")}
          </label>
        )}
        <div className="space-y-3 rounded-xl border bg-muted/30 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold">{t("atlas.choose_model")}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!ready}
              onClick={() => void run("models")}
            >
              <RefreshCw
                className={busy === "models" ? "size-4 animate-spin" : "size-4"}
              />
              {t("atlas.discover")}
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant={model === "auto" ? "default" : "outline"}
              onClick={() => setModel("auto")}
            >
              <Sparkles className="size-3.5" />
              {t("atlas.recommended")}
            </Button>
            {kind === "OpenRouter" && (
              <>
                <Button
                  size="sm"
                  variant={model === "openrouter/free" ? "default" : "outline"}
                  onClick={() => setModel("openrouter/free")}
                >
                  {t("atlas.or_free")}
                </Button>
                <Button
                  size="sm"
                  variant={model === "openrouter/auto" ? "default" : "outline"}
                  onClick={() => setModel("openrouter/auto")}
                >
                  {t("atlas.or_auto")}
                </Button>
              </>
            )}
          </div>
          {ids.length > 0 && (
            <>
              <Input
                type="search"
                aria-label={t("atlas.filter_models")}
                placeholder={t("atlas.filter_models")}
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
              <div
                className="max-h-48 overflow-y-auto rounded-lg border bg-background"
                aria-label={t("atlas.models_list")}
              >
                {filtered.length === 0 && (
                  <p className="p-3">{t("atlas.no_models")}</p>
                )}
                {filtered.map((id) => (
                  <button
                    type="button"
                    key={id}
                    aria-pressed={id === model}
                    className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted aria-pressed:bg-teal-100 dark:aria-pressed:bg-teal-900"
                    onClick={() => {
                      setModel(id);
                      setMessage("");
                    }}
                  >
                    <span className="break-all">{id}</span>
                    {id === model && <Check className="size-4" />}
                  </button>
                ))}
              </div>
            </>
          )}
          <label className={label}>
            {t("atlas.model")}
            <Input
              value={model}
              placeholder={t("atlas.manual_id")}
              onChange={(e) => setModel(e.target.value)}
            />
          </label>
          {model === "auto" && (
            <>
              <label className={label}>
                {t("atlas.model_priority")}
                <select
                  className={field}
                  value={preferences.preference}
                  onChange={(e) =>
                    change({
                      preference: e.target.value as Options["preference"],
                    })
                  }
                >
                  {(["quality", "speed", "free"] as const).map((x) => (
                    <option value={x} key={x}>
                      {t(("atlas." + x) as "atlas.quality")}
                    </option>
                  ))}
                </select>
              </label>
              <p className="text-xs text-muted-foreground">
                {t("atlas.auto_hint")}
              </p>
            </>
          )}
        </div>
        {primary && (
          <>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={preferences.home}
                onChange={(e) => change({ home: e.target.checked })}
              />
              {t("atlas.enable_search")}
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={preferences.ingest}
                onChange={(e) => change({ ingest: e.target.checked })}
              />
              {t("atlas.ingest_enable")}
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={preferences.fallback}
                onChange={(e) => change({ fallback: e.target.checked })}
              />
              {t("atlas.use_backups")}
            </label>
            <details className="rounded-lg border p-3">
              <summary className="cursor-pointer font-medium">
                {t("atlas.tuning")}
              </summary>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <label className={label}>
                  {t("atlas.scope")}
                  <select
                    className={field}
                    value={preferences.scope}
                    onChange={(e) =>
                      change({ scope: e.target.value as Options["scope"] })
                    }
                  >
                    {(["personal", "manual", "all"] as const).map((x) => (
                      <option value={x} key={x}>
                        {t(("atlas." + x) as "atlas.personal")}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={label}>
                  {t("atlas.style")}
                  <select
                    className={field}
                    value={preferences.style}
                    onChange={(e) =>
                      change({ style: e.target.value as Options["style"] })
                    }
                  >
                    {(["brief", "detailed", "steps", "compare"] as const).map(
                      (x) => (
                        <option value={x} key={x}>
                          {t(("atlas." + x) as "atlas.brief")}
                        </option>
                      ),
                    )}
                  </select>
                </label>
                {(
                  [
                    ["timeout", 5, 60],
                    ["tokens", 128, 4096],
                    ["citations", 1, 12],
                    ["syncHours", 0, 168],
                  ] as const
                ).map(([k, min, max]) => (
                  <label key={k} className={label}>
                    {t(
                      (k === "syncHours"
                        ? "atlas.sync_hours"
                        : "atlas." + k) as "atlas.tokens",
                    )}
                    <Input
                      type="number"
                      min={min}
                      max={max}
                      value={preferences[k]}
                      onChange={(e) => change({ [k]: Number(e.target.value) })}
                      onBlur={() =>
                        change({
                          [k]: Math.min(
                            max,
                            Math.max(min, Math.round(preferences[k])),
                          ),
                        })
                      }
                    />
                  </label>
                ))}
                <label className={label}>
                  {t("atlas.additional")}
                  <Input
                    value={preferences.additional}
                    onChange={(e) => change({ additional: e.target.value })}
                  />
                </label>
                <label className="flex items-center gap-2 sm:col-span-2">
                  <input
                    type="checkbox"
                    checked={preferences.expand}
                    onChange={(e) => change({ expand: e.target.checked })}
                  />
                  {t("atlas.expand_query")}
                </label>
                <label className="flex items-center gap-2 sm:col-span-2">
                  <input
                    type="checkbox"
                    checked={preferences.schemaPlanning}
                    onChange={(e) =>
                      change({ schemaPlanning: e.target.checked })
                    }
                  />
                  {t("atlas.schema_planning")}
                </label>
                <label className="flex items-center gap-2 sm:col-span-2">
                  <input
                    type="checkbox"
                    checked={preferences.compactContext}
                    onChange={(e) =>
                      change({ compactContext: e.target.checked })
                    }
                  />
                  {t("atlas.compact_context")}
                </label>
                <label className="flex items-center gap-2 sm:col-span-2">
                  <input
                    type="checkbox"
                    checked={preferences.splitNotes}
                    onChange={(e) => change({ splitNotes: e.target.checked })}
                  />
                  {t("atlas.split_notes")}
                </label>
                <label className="flex items-center gap-2 sm:col-span-2">
                  <input
                    type="checkbox"
                    checked={preferences.autoTags}
                    onChange={(e) => change({ autoTags: e.target.checked })}
                  />
                  {t("atlas.auto_tags")}
                </label>
                <label className="flex items-center gap-2 sm:col-span-2">
                  <input
                    type="checkbox"
                    checked={preferences.probeWebUi}
                    onChange={(e) => change({ probeWebUi: e.target.checked })}
                  />
                  {t("atlas.probe_web_ui")}
                </label>
                <label className={label + " sm:col-span-2"}>
                  {t("atlas.instructions")}
                  <textarea
                    className={field}
                    maxLength={1000}
                    value={preferences.instructions}
                    onChange={(e) => change({ instructions: e.target.value })}
                  />
                </label>
                <label className={label + " sm:col-span-2"}>
                  {t("atlas.organize_instructions")}
                  <textarea
                    className={field}
                    maxLength={1000}
                    value={preferences.organizeInstructions}
                    onChange={(e) =>
                      change({ organizeInstructions: e.target.value })
                    }
                  />
                </label>
              </div>
            </details>
          </>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={!ready || !model.trim()}
            onClick={() => void run("save")}
          >
            {t("atlas.save_config")}
          </Button>
          <Button
            disabled={!ready}
            variant="outline"
            onClick={() => void run("test")}
          >
            <ShieldCheck className="size-4" />
            {t("atlas.probe")}
          </Button>
          {saved && (
            <Button variant="ghost" onClick={() => void run("remove")}>
              {t("atlas.forget")}
            </Button>
          )}
        </div>
      </fieldset>
      <p
        role="status"
        className={
          failed ? "text-destructive" : "text-sm text-muted-foreground"
        }
      >
        {busy ? t("atlas.loading") : message || t("atlas.model_test_warning")}
      </p>
    </div>
  );
}

export default function AtlasModels({
  data,
}: {
  data: Partial<Record<Slot, Saved>>;
}) {
  const { t } = useTranslation();
  const [active, setActive] = useState<Slot | null>(
    data.assistant ? null : "assistant",
  );
  return (
    <section className="space-y-3">
      <h2 className="font-semibold">{t("atlas.ai_group")}</h2>
      <p className="text-sm text-muted-foreground">{t("atlas.routing_help")}</p>
      <div className="divide-y rounded-2xl border bg-background">
        {(["assistant", "backup", "reserve"] as const).map((name) => {
          const saved = data[name];
          return (
            <div key={name}>
              <button
                aria-expanded={name === active}
                className="flex w-full items-center gap-3 rounded-xl p-4 text-start hover:bg-muted/50"
                onClick={() => setActive(active === name ? null : name)}
              >
                <Sparkles className="size-4 shrink-0 text-teal-700 dark:text-teal-300" />
                <span className="min-w-0 flex-1 text-sm font-medium">
                  {t(names[name])}
                  {saved && (
                    <span className="block truncate text-xs text-muted-foreground">
                      {new URL(saved.origin).host} ·{" "}
                      {saved.detail === "auto"
                        ? t("atlas.recommended")
                        : saved.detail}
                    </span>
                  )}
                </span>
                <span className="text-xs text-muted-foreground">
                  {saved ? t("atlas.linked") : t("atlas.local_only")}
                </span>
                <ChevronDown
                  className={active === name ? "size-4 rotate-180" : "size-4"}
                />
              </button>
              {active === name && (
                <Profile key={name} name={name} saved={saved} />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
