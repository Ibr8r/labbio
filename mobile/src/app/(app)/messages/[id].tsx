import { Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { FlatList, KeyboardAvoidingView, Platform, Pressable, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { trpc } from "@/api/trpc";
import { useI18n } from "@/i18n";
import { errorText } from "@/i18n/errors";
import { formatDate } from "@/lib/format";
import { openPrivateFile } from "@/native/files";
import { Empty, Failed, Icon, Loading, Notice, T } from "@/ui/kit";
import { useTheme } from "@/ui/theme";

const PAGE = 50;

export default function Chat() {
  const id = String(useLocalSearchParams<{ id: string }>().id ?? "");
  const { L, locale } = useI18n();
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const utils = trpc.useUtils();
  // the newest messages, more of them when scrolling back (the server gives up to 200 at once)
  const [size, setSize] = useState(PAGE);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState<{ tone: "warn" | "bad"; text: string } | null>(null);
  const q = trpc.messaging.messages.useQuery({ conversationId: id, page: 1, pageSize: size }, { refetchInterval: 10_000, placeholderData: (p) => p });
  const send = trpc.messaging.send.useMutation({
    onSuccess: (r) => {
      setDraft("");
      setNote(r.blocked ? { tone: "warn", text: L("حُذفت وسائل الاتصال من الرسالة. شاركوها بعد الترسية فقط.", "Contact details were removed. Share them only after award.") } : null);
      void utils.messaging.messages.invalidate({ conversationId: id });
      void utils.messaging.list.invalidate();
    },
    onError: (e) => setNote({ tone: "bad", text: errorText(e, locale) }),
  });
  if (q.isLoading) return <Loading />;
  if (!q.data) return <Failed error={q.error} retry={() => void q.refetch()} />;
  const { conversation: conv, items, total } = q.data;
  const subject = conv.subject && !/^(ticket|dispute):/.test(conv.subject) ? conv.subject : L("محادثة", "Conversation");
  const body = draft.trim();
  const off = !body || send.isPending || conv.blocked;
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding" keyboardVerticalOffset={insets.top + (Platform.OS === "ios" ? 44 : 56)}>
      <Stack.Screen options={{ title: subject }} />
      <FlatList
        inverted={items.length > 0}
        data={[...items].reverse()}
        keyExtractor={(m) => m.id}
        contentContainerStyle={{ padding: 16, gap: 10, flexGrow: 1 }}
        onEndReached={() => { if (items.length < total && size < 200) setSize((n) => Math.min(200, n + PAGE)); }}
        ListEmptyComponent={<Empty icon="chatbubble-ellipses-outline" title={L("لا رسائل بعد", "No messages yet")} hint={L("أرسل أول رسالة بالأسفل.", "Send the first message below.")} />}
        renderItem={({ item: m }) => (
          <View style={{ alignSelf: m.mine ? "flex-end" : "flex-start", maxWidth: "85%", borderRadius: 14, borderWidth: 1, borderColor: c.border, backgroundColor: m.mine ? c.accent : c.card, paddingHorizontal: 14, paddingVertical: 8 }}>
            {m.senderUserId == null || m.type === "system" ? <T size={12} weight="semi" tone="muted">{L("لبيبد", "LabiBid")}</T> : null}
            {m.body ? <T selectable>{m.body}</T> : null}
            {m.attachments.map((a) => (
              <Pressable key={a.id} accessibilityRole="button" style={{ flexDirection: "row", gap: 6, alignItems: "center", minHeight: 40 }} onPress={() => openPrivateFile(a.id, a.name, a.mime).catch((e) => setNote({ tone: "bad", text: errorText(e, locale) }))}>
                <Icon name="attach" size={18} color={c.link} /><T tone="link" style={{ flexShrink: 1 }}>{a.name}</T>
              </Pressable>
            ))}
            <T size={11} tone="muted">{formatDate(m.createdAt, locale)}</T>
          </View>
        )}
      />
      <View style={{ borderTopWidth: 1, borderColor: c.border, backgroundColor: c.card, padding: 10, paddingBottom: insets.bottom + 10, gap: 8 }}>
        {note ? <Notice tone={note.tone}>{note.text}</Notice> : null}
        {conv.blocked ? <T tone="muted">{L("هذه المحادثة محظورة. ألغِ الحظر من صفحة الرسائل في الموقع لتكتب فيها.", "This conversation is blocked. Unblock it from Messages on the site to write in it.")}</T> : (
          <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
            <TextInput value={draft} onChangeText={setDraft} multiline maxLength={4000} editable={!send.isPending} placeholder={L("اكتب رسالتك…", "Write a message…")} placeholderTextColor={c.mutedText} accessibilityLabel={L("رسالتك", "Your message")}
              style={{ flex: 1, minHeight: 46, maxHeight: 130, borderWidth: 1, borderColor: c.input, borderRadius: 22, paddingHorizontal: 16, paddingVertical: 10, color: c.text, fontFamily: "Cairo-Regular", fontSize: 15, textAlign: locale === "ar" ? "right" : "left" }} />
            <Pressable disabled={off} accessibilityRole="button" accessibilityLabel={L("إرسال", "Send")} onPress={() => send.mutate({ conversationId: id, body, attachmentIds: [] })}
              style={{ width: 46, height: 46, borderRadius: 23, alignItems: "center", justifyContent: "center", backgroundColor: c.primary, opacity: off ? 0.45 : 1 }}>
              <View style={{ transform: [{ scaleX: locale === "ar" ? -1 : 1 }] }}><Icon name="send" color={c.onPrimary} size={20} /></View>
            </Pressable>
          </View>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}
