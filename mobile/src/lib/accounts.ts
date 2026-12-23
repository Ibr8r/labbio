/**
 * One sign-in, several accounts: personal buyer, buyer companies, the service provider profile, merchants.
 * Keys are the server's own ("buyer", "provider", "company:<orgId>", "supplier:<orgId>").
 */
export type AccountKind = "buyer" | "company" | "provider" | "supplier";
export type Account = { key: string; kind: AccountKind; orgId?: string; nameAr: string; nameEn: string; role?: string };

type Membership = { orgId: string; type: string; role: string; name: string; nameAr?: string | null; nameEn?: string | null };
export type AccountSource = { user: { name?: string | null }; provider: { displayName?: string | null } | null; memberships: Membership[] };

export function accountsOf(b: AccountSource): Account[] {
  const org = (kind: "company" | "supplier", type: string): Account[] =>
    b.memberships
      .filter((m) => m.type === type)
      .map((m) => ({ key: `${kind}:${m.orgId}`, kind, orgId: m.orgId, role: m.role, nameAr: m.nameAr || m.nameEn || m.name, nameEn: m.nameEn || m.nameAr || m.name }));
  const me = b.user.name || "";
  return [
    { key: "buyer", kind: "buyer", nameAr: me, nameEn: me },
    ...org("company", "buyer_company"),
    ...(b.provider ? [{ key: "provider", kind: "provider" as const, nameAr: b.provider.displayName || me, nameEn: b.provider.displayName || me }] : []),
    ...org("supplier", "supplier"),
  ];
}

/** The remembered account if the person still has it, else the workspace last used on the site, else the first. */
export function pickAccount(accounts: Account[], remembered: string | null, workspace?: string | null): Account {
  return accounts.find((a) => a.key === remembered) ?? accounts.find((a) => a.kind === workspace) ?? accounts[0];
}

/** Sent as x-labbio-account, only for the accounts that compete with offers (same rule as the site). */
export function accountHeaderFor(a: Pick<Account, "key" | "kind"> | null): string | undefined {
  return a && (a.kind === "provider" || a.kind === "supplier") ? a.key : undefined;
}
