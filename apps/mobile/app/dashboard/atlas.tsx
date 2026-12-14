import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Keyboard,
  Linking,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { uuid } from "expo";
import { Stack } from "expo-router";
import * as SecureStore from "expo-secure-store";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Text } from "@/components/ui/Text";
import type { AtlasRecord, Receipt } from "@/lib/atlas";
import { atlasClient, AtlasError, captureSchema } from "@/lib/atlas";
import { useTranslation } from "@/lib/i18n/hooks";
import type { Settings } from "@/lib/settings";
import useAppSettings from "@/lib/settings";

export default function AtlasScreen() {
  const { settings } = useAppSettings();
  const key = useMemo(
    () =>
      uuid.v5(
        JSON.stringify([settings.address, settings.apiKey]),
        "8255e77e-ffcf-42c6-a4e9-4b0a7edd4a46",
      ),
    [settings.address, settings.apiKey],
  );
  if (!settings.apiKey) return null;
  return <Atlas key={key} storageKey={`atlas.${key}`} settings={settings} />;
}

function Atlas({
  settings,
  storageKey,
}: {
  settings: Settings;
  storageKey: string;
}) {
  const { t } = useTranslation();
  const { bottom } = useSafeAreaInsets();
  const api = useMemo(() => atlasClient(settings), [settings]);
  const [query, setQuery] = useState("");
  const [records, setRecords] = useState<AtlasRecord[]>();
  const [searchError, setSearchError] = useState("");
  const [revision, refresh] = useState(0);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [why, setWhy] = useState("");
  const [pending, setPending] = useState<string>();
  const [receipt, setReceipt] = useState<Receipt>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [storageFailed, setStorageFailed] = useState(false);

  useEffect(() => {
    try {
      const raw = SecureStore.getItem(storageKey);
      if (!raw) return;
      const saved = captureSchema.parse(JSON.parse(raw));
      setText(saved.text);
      setWhy(saved.why ?? "");
      setPending(saved.requestId);
      setEditing(true);
    } catch {
      setStorageFailed(true);
    }
  }, [storageKey]);

  useEffect(() => {
    const controller = new AbortController();
    setRecords(undefined);
    setSearchError("");
    const timer = setTimeout(async () => {
      try {
        const results = await api.search(query.trim(), controller.signal);
        if (!controller.signal.aborted) setRecords(results);
      } catch (reason) {
        if (!controller.signal.aborted)
          setSearchError(
            reason instanceof AtlasError ? reason.message : t("atlas.failed"),
          );
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, revision, api, t]);

  async function save() {
    Keyboard.dismiss();
    setBusy(true);
    setError("");
    const body = {
      text,
      why: why.trim() || undefined,
      requestId: pending ?? uuid.v4(),
    };
    try {
      if (!pending) {
        try {
          SecureStore.setItem(storageKey, JSON.stringify(body));
          setPending(body.requestId);
        } catch {
          setError(t("atlas.storage"));
          return;
        }
      }
      const result = await api.capture(body);
      await SecureStore.deleteItemAsync(storageKey);
      setReceipt(result);
      setPending(undefined);
      setText("");
      setWhy("");
      setEditing(false);
      setQuery("");
      refresh((value) => value + 1);
    } catch (reason) {
      setError(
        reason instanceof AtlasError ? reason.message : t("atlas.failed"),
      );
    } finally {
      setBusy(false);
    }
  }

  async function undo() {
    if (!receipt) return;
    setBusy(true);
    setError("");
    try {
      await api.undo(receipt.receiptId);
      setReceipt(undefined);
      refresh((value) => value + 1);
    } catch (reason) {
      setError(
        reason instanceof AtlasError ? reason.message : t("atlas.failed"),
      );
    } finally {
      setBusy(false);
    }
  }

  function discard() {
    Alert.alert(
      t("app.discard_changes_title"),
      t("app.discard_changes_message"),
      [
        { text: t("actions.keep_editing"), style: "cancel" },
        {
          text: t("actions.discard"),
          style: "destructive",
          onPress: async () => {
            try {
              await SecureStore.deleteItemAsync(storageKey);
              setPending(undefined);
              setError("");
            } catch {
              setError(t("atlas.storage"));
            }
          },
        },
      ],
    );
  }

  return (
    <>
      <Stack.Screen
        options={{
          title: "DenAtlas",
          headerLargeTitle: false,
          headerTransparent: false,
        }}
      />
      <FlatList
        className="flex-1 bg-background"
        contentContainerStyle={{
          padding: 16,
          paddingBottom: bottom + 24,
          maxWidth: 760,
          width: "100%",
          alignSelf: "center",
        }}
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        data={records ?? []}
        keyExtractor={(item) => item.id}
        ListHeaderComponent={
          <View className="gap-3 pb-3">
            <Input
              accessibilityLabel={t("atlas.search")}
              placeholder={t("atlas.search")}
              autoCapitalize="none"
              returnKeyType="search"
              clearButtonMode="while-editing"
              value={query}
              onChangeText={setQuery}
            />
            {storageFailed ? (
              <Text>{t("atlas.storage")}</Text>
            ) : (
              <Button
                variant="tonal"
                disabled={busy}
                onPress={() => setEditing(!editing)}
              >
                <Text>{editing ? t("actions.done") : t("atlas.new")}</Text>
              </Button>
            )}
            {editing && (
              <>
                <Input
                  multiline
                  textAlignVertical="top"
                  editable={!busy && !pending}
                  accessibilityLabel={t("atlas.note")}
                  placeholder={t("atlas.note")}
                  value={text}
                  onChangeText={setText}
                />
                <Input
                  editable={!busy && !pending}
                  accessibilityLabel={t("atlas.why")}
                  placeholder={t("atlas.why")}
                  value={why}
                  onChangeText={setWhy}
                />
                {pending && !busy && (
                  <>
                    <Text>{t("atlas.pending")}</Text>
                    <Button variant="plain" onPress={discard}>
                      <Text>{t("actions.discard")}</Text>
                    </Button>
                  </>
                )}
                <Button disabled={busy || !text.trim()} onPress={save}>
                  <Text>{pending ? t("actions.retry") : t("atlas.save")}</Text>
                </Button>
              </>
            )}
            {busy && <ActivityIndicator />}
            {!!error && <Text accessibilityRole="alert">{error}</Text>}
            {receipt && (
              <View className="gap-2 rounded-xl bg-card p-4">
                <Text accessibilityLiveRegion="polite">
                  {t("atlas.saved", { count: receipt.count })}
                </Text>
                {receipt.tasks.map((task, index) => (
                  <Text key={index}>{t("atlas.proposal", { task })}</Text>
                ))}
                <Button variant="secondary" disabled={busy} onPress={undo}>
                  <Text>{t("actions.undo")}</Text>
                </Button>
              </View>
            )}
          </View>
        }
        ListEmptyComponent={
          searchError ? (
            <View className="gap-2">
              <Text>{searchError}</Text>
              <Button
                variant="secondary"
                onPress={() => refresh((value) => value + 1)}
              >
                <Text>{t("actions.retry")}</Text>
              </Button>
            </View>
          ) : records ? (
            <Text color="secondary">{t("atlas.empty")}</Text>
          ) : (
            <ActivityIndicator />
          )
        }
        renderItem={({ item }) => {
          const url = item.url;
          return (
            <View className="mb-3 gap-2 rounded-xl bg-card p-4">
              <Text variant="heading" selectable>
                {item.title}
              </Text>
              <Text variant="footnote" color="secondary">
                {item.source} · {new Date(item.createdAt).toLocaleDateString()}{" "}
                · {t("atlas.observations", { count: item.observations })}
              </Text>
              <Text selectable>
                {item.why
                  ? t("atlas.reason", { why: item.why })
                  : t("atlas.unknown")}
              </Text>
              {!!item.text && item.text !== item.title && (
                <Text selectable color="secondary">
                  {item.text}
                </Text>
              )}
              {url && /^https?:\/\//i.test(url) && (
                <Text
                  accessibilityRole="link"
                  className="py-2 text-primary underline"
                  onPress={() =>
                    Linking.openURL(url).catch(() =>
                      Alert.alert(t("atlas.link_error")),
                    )
                  }
                >
                  {url}
                </Text>
              )}
            </View>
          );
        }}
      />
    </>
  );
}
