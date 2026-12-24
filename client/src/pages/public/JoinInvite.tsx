import { useEffect } from "react";
import { Link, useParams } from "wouter";
import { UserPlus } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { useMe } from "@/lib/me";
import { Button } from "@/components/ui/button";
import { Note, PageSkeleton } from "@/components/app/ui";
import { rememberInvite } from "@/lib/invite";

/** /join/<code>: someone's invite link. Keeps the code so it counts once the visitor makes an account. */
export default function JoinInvite() {
  const { L } = useI18n();
  const code = (useParams<{ code: string }>().code ?? "").toUpperCase();
  const me = useMe();
  const q = trpc.invite.preview.useQuery({ code }, { enabled: /^[A-Z0-9]{8}$/.test(code), retry: false });
  useEffect(() => { if (q.data?.valid) rememberInvite(code); }, [q.data?.valid, code]);
  if (q.isLoading || me.isLoading) return <PageSkeleton />;
  const valid = q.data?.valid;
  return (
    <main className="mx-auto max-w-xl px-4 py-16 text-center" data-testid="join-invite">
      <UserPlus className="mx-auto size-10 text-teal-600" aria-hidden />
      <h1 className="mt-4 text-2xl font-bold">{valid ? (q.data?.inviter ? L(`${q.data.inviter} يدعوك إلى لبيبد`, `${q.data.inviter} invites you to LabiBid`) : L("دعوة إلى لبيبد", "An invite to LabiBid")) : L("الرابط غير صالح", "This link is not valid")}</h1>
      <p className="mt-3 text-muted-foreground">{L("اطلب الخدمة التي تحتاجها، ودع المحترفين الموثّقين يتنافسون بعروضهم. التسجيل مجاني.", "Ask for the service you need and let verified professionals compete with their offers. Signing up is free.")}</p>
      <div className="mt-6 flex justify-center gap-2">
        {me.data ? (
          <>
            <Note tone="info" className="text-start">{L("لديك حساب بالفعل، فلا تُحتسب الدعوة لحساب قائم.", "You already have an account; invites count only for new accounts.")}</Note>
          </>
        ) : (
          <Button asChild size="lg" data-testid="join-signup"><Link href="/login">{L("أنشئ حسابك", "Create your account")}</Link></Button>
        )}
      </div>
      <p className="mt-4 text-sm"><Link href="/" className="underline">{L("تعرّف على لبيبد", "Learn about LabiBid")}</Link></p>
    </main>
  );
}
