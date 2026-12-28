import { useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useI18n } from "@/i18n";
import { useAccount } from "@/lib/account";
import type { Account, AccountKind } from "@/lib/accounts";
import { useSession } from "@/lib/session";
import { Card, Icon, Row, T, type IconName } from "./kit";
import { useTheme } from "./theme";

const ICONS: Record<AccountKind, IconName> = { buyer: "person", company: "business", provider: "construct", supplier: "storefront" };

export function AccountSwitcher() {
  const { L, locale } = useI18n();
  const { c } = useTheme();
  const { accounts, account, switchTo } = useAccount();
  const { status } = useSession(); // a sheet would float above the lock screen
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const kind = (k: AccountKind) => ({ buyer: L("حساب شخصي", "Personal account"), company: L("شركة مشترية", "Buyer company"), provider: L("مزوّد خدمة", "Service provider"), supplier: L("تاجر / مورّد", "Merchant / supplier") })[k];
  const name = (a: Account) => (locale === "ar" ? a.nameAr : a.nameEn) || kind(a.kind);
  const many = accounts.length > 1;
  return (
    <>
      <Card>
        <Row icon={ICONS[account.kind]} iconColor={c[account.kind]} title={name(account)} sub={kind(account.kind)} trailing={many ? <Icon name="swap-horizontal" /> : undefined} onPress={many ? () => setOpen(true) : undefined} />
      </Card>
      <Modal visible={open && status === "signedIn"} transparent animationType="slide" onRequestClose={() => setOpen(false)}>
        <View style={{ flex: 1, justifyContent: "flex-end" }}>
          <Pressable style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.45)" }} onPress={() => setOpen(false)} accessibilityRole="button" accessibilityLabel={L("إغلاق", "Close")} />
          <View accessibilityViewIsModal style={{ backgroundColor: c.card, borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: "75%", padding: 20, paddingBottom: insets.bottom + 20 }}>
            <T size={18} weight="bold">{L("التبديل بين الحسابات", "Switch account")}</T>
            <ScrollView>
              {accounts.map((a) => (
                <Row key={a.key} role="radio" selected={a.key === account.key} icon={ICONS[a.kind]} iconColor={c[a.kind]} title={name(a)} sub={kind(a.kind)}
                  trailing={a.key === account.key ? <Icon name="checkmark-circle" color={c.primary} /> : undefined}
                  onPress={() => { setOpen(false); if (a.key !== account.key) switchTo(a); }} />
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}
