import { useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { useMe, type Workspace } from "@/lib/me";
import { getActiveOrg, pickOrg } from "@/lib/activeOrg";
import { ConfirmDialog } from "./ui";
import { useAccounts, useSwitchAccount, type Account } from "./HeaderMenus";

/**
 * The account the user was in before starting to create a new one: the saved account (the server only saves an
 * account the user really has, so it is never the one being created), its remembered company, else the personal account.
 */
export function useReturnAccount(): Account | undefined {
  const me = useMe();
  const accounts = useAccounts();
  const saved = me.data?.settings?.activeWorkspace as Workspace | undefined;
  const personal = accounts.find((a) => a.ws === "buyer");
  if (!saved) return personal;
  if (saved === "company" || saved === "supplier") {
    const own = accounts.filter((a) => a.ws === saved).map((a) => ({ ...a, orgId: a.orgId! }));
    return pickOrg(own, null, getActiveOrg(me.data?.user.id, saved)) ?? personal;
  }
  return accounts.find((a) => a.ws === saved) ?? personal;
}

/**
 * Stop creating an account and go back to the account you were in. Nothing is created or saved; when something was
 * already typed it asks first, so a stray tap doesn't throw the form away.
 */
export function CancelCreate({ dirty = false, label, variant = "outline", className, onStop }: {
  dirty?: boolean; label?: string; variant?: "outline" | "ghost"; className?: string;
  /** Close an inline form instead of leaving the page. */
  onStop?: () => void;
}) {
  const { L } = useI18n();
  const back = useReturnAccount();
  const sw = useSwitchAccount();
  const [ask, setAsk] = useState(false);
  const leave = () => { setAsk(false); if (onStop) onStop(); else if (back) void sw.go(back, back.ws); };
  return <>
    <Button type="button" variant={variant} className={className} disabled={sw.pending} onClick={() => (dirty ? setAsk(true) : leave())}>
      <X className="size-4" aria-hidden />{label ?? L("إيقاف الإنشاء", "Stop creating")}
    </Button>
    <ConfirmDialog open={ask} onOpenChange={setAsk} title={L("إيقاف إنشاء الحساب؟", "Stop creating this account?")}
      description={onStop || !back ? L("لن يُنشأ الحساب ولن يُحفظ ما كتبته.", "The account won't be created and what you typed won't be saved.")
        : L(`لن يُنشأ الحساب ولن يُحفظ ما كتبته. ستعود إلى: ${back.title}.`, `The account won't be created and what you typed won't be saved. You'll go back to: ${back.title}.`)}
      confirmLabel={L("نعم، أوقف الإنشاء", "Yes, stop")} cancelLabel={L("متابعة الإنشاء", "Keep going")} onConfirm={leave} destructive />
  </>;
}
